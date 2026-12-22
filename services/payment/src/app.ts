import { registerErrorHandler, checkRateLimit } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { Readable } from "node:stream";
import { ERROR_CODES, type ApiErrorResponse, type ApiSuccessResponse, type InternalEventType, serviceTokenOk, toDecimal } from "@gp/shared-types";
import type { PaymentEnv } from "./env.js";
import { confirmationRequirements } from "./env.js";
import type { CreatePaymentInput, PaymentRepository, PaymentRow } from "./repo.js";
import {
  DEPOSIT_STATUSES,
  canonicalNetwork,
  deriveDepositAddress,
  isFullyConfirmed,
  isPaymentStatus,
  type PaymentStatus,
  isPositiveAmount,
  normaliseAmount,
  resolveNetwork,
  verifyWebhookSignature,
  walletCreditKey,
  withdrawalStatus,
  withdrawalDebitKey,
  withdrawalReversalKey,
  depositAddressMatches,
  isAutoApproved,
  resolveFiatProvider,
} from "./payment.js";
import { scoreWithdrawal } from "./risk.js";

declare module "fastify" {
  interface FastifyRequest {
    payment?: { userId: string };
  }
}

/** Canonical UUID (any version) as Postgres' uuid type accepts it. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const value = headers[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** payments.idempotency_key is varchar(120); never let an oversized key reach PG. */
const IDEMPOTENCY_KEY_MAX = 120;
/**
 * openapi.yaml declares Idempotency-Key as a *header* on deposit and withdrawal,
 * so a caller following the contract must get the same replay protection as a
 * caller sending it in the body. Header wins when both are present.
 */
function resolveIdempotencyKey(req: FastifyRequest, bodyKey: unknown): { key: string | null; invalid: boolean } {
  const raw = headerString(req.headers, "idempotency-key") ?? (typeof bodyKey === "string" ? bodyKey : "");
  const key = raw.trim();
  if (!key) return { key: null, invalid: false };
  return key.length <= IDEMPOTENCY_KEY_MAX
    ? { key, invalid: false }
    : { key: null, invalid: true };
}

function success<T>(data: T, requestId: string): ApiSuccessResponse<T> {
  return { request_id: requestId, success: true, data };
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = { request_id: requestId, error: { code, message, ...(details ? { details } : {}) } };
  return reply.code(status).send(body);
}

/** Never leak a full destination (bank/crypto address) into list responses. */
function publicPayment(row: PaymentRow) {
  return {
    id: row.id,
    direction: row.direction,
    method: row.method,
    currency: row.currency,
    amount: row.amount,
    status: row.status,
    provider: row.provider,
    cryptoAddress: row.cryptoAddress,
    txHash: row.txHash,
    confirmations: row.confirmations,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface PaymentAppDeps {
  env: PaymentEnv;
  repo: PaymentRepository;
  /**
   * Rate-limit store. Production supplies it from `REDIS_URL` (the default),
   * tests inject `ioredis-mock`: without the seam the suite dialled a real
   * 127.0.0.1:6379 and every request failed on ECONNREFUSED.
   */
  redis?: Redis;
  /** Wallet internal client. Required before any deposit can credit. */
  wallet?: {
    credit(input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }): Promise<boolean>;
    /**
     * Debit, needed by withdrawals.
     *
     * This did not exist, and that is why a withdrawal never reduced a balance: the service
     * had no way to take the money out at all. A below-threshold withdrawal is approved on
     * request and a larger one on review, and neither charged anything -- so the balance a
     * player sees never fell, however many withdrawals had been paid out.
     */
    debit(input: {
      userId: string;
      amount: string;
      type: string;
      referenceType: string;
      referenceId: string;
      idempotencyKey: string;
    }): Promise<{ ok: boolean; code?: string; message?: string; replayed?: boolean }>;
    /**
     * Current withdrawable (main) balance, used by the withdrawal risk score.
     * `null` means the balance could not be read; the caller must then fail
     * closed instead of treating the account as funded.
     */
    balance(userId: string): Promise<string | null>;
  } | null;
  publish?: (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
  /** Seed for address derivation; injected so tests are deterministic. */
  addressSeed?: string;
}

export async function buildPaymentService(deps: PaymentAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const required = confirmationRequirements(env.CRYPTO_CONFIRMATIONS);
  const seed = deps.addressSeed ?? env.SERVICE_TOKEN;
  const redis = deps.redis ?? new Redis(env.REDIS_URL);
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "payment");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "rate limit exceeded" } });
    }
  });

  /**
   * Validate payment gateway configuration before registering routes.
   *
   * Item 9 — Financial Regulation: Payment gateway licensing compliance.
   * Real-money payment processing requires provider-specific webhook secrets
   * and a configured wallet service. Missing configuration is logged as a
   * warning in development/test and rejected as a hard error in production
   * to prevent silently processing payments without proper gateway
   * configuration.
   */
  validatePaymentGatewayConfig(env);

  /**
   * Keep the exact bytes the provider sent, scoped to the webhook routes.
   *
   * A webhook signature covers the bytes on the wire, so verifying it against
   * `JSON.stringify(parsedBody)` re-serialises rather than verifies. The two are identical
   * only when the provider's serializer happens to match ours, and when they differ the
   * HMAC simply does not match -- a legitimate deposit is answered 401 and the money is
   * never credited, with nothing to explain why.
   *
   * Concretely: Python's `json.dumps` escapes non-ASCII by default, so one accented or
   * non-Latin character in a memo or address changes the bytes; pretty-printed payloads and
   * exponent notation do the same.
   *
   * Scoped to the webhook paths because this exists for their signature check, and a
   * body-reading hook in front of every route would put that cost on unrelated paths for
   * no gain. Returning the raw string hands it to the normal JSON parser, so nothing else
   * about request handling changes.
   */
  app.addHook("preParsing", async (req, _reply, payload) => {
    if (!req.url?.startsWith("/v1/payments/webhook/")) return payload;
    // a body-less request has nothing to capture, and awaiting an absent stream hangs
    if (!payload) return payload;

    const chunks: Buffer[] = [];
    if (typeof payload === "string") {
      chunks.push(Buffer.from(payload, "utf8"));
    } else if (Buffer.isBuffer(payload)) {
      chunks.push(payload);
    } else {
      for await (const chunk of payload as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    (req as { rawBody?: string }).rawBody = raw;
    // a stream, not the string: the JSON parser calls setEncoding on whatever comes back
    // from preParsing, so handing it a string throws rather than parsing
    return Readable.from([Buffer.from(raw, "utf8")]);
  });
  registerErrorHandler(app as any);

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true } satisfies FastifyCorsOptions);

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  const reqId = (req: FastifyRequest): string => String(req.headers["x-request-id"] ?? "");

  /** One canonical confirmation event, with the fields 03_DATABASE.md requires. */
  const publishConfirmed = async (row: PaymentRow, creditedAmount: string): Promise<void> => {
    await deps.publish?.("payment.confirmed", {
      paymentId: row.id,
      userId: row.userId,
      direction: row.direction,
      // A crypto payment is created with amount 0; the persisted, provider-confirmed
      // amount is the one that was credited and the one downstream risk checks sum.
      amount: creditedAmount,
      currency: row.currency,
    });
  };

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return;
    }
    req.payment = { userId };
  };

  /**
   * Replay-safe create.
   *
   * A read-then-insert is not enough: two concurrent retries both see no row,
   * both debit (the wallet replays the debit key, but the loser still has no
   * payment row), and the unique constraint turns the loser into a 500 while
   * the money has already moved. Catch the unique race and return the winner.
   *
   * A replay must also describe the same request. Returning an unrelated
   * payment just because it happens to share a key would let a caller attach a
   * second, different withdrawal to the first one's status and destination.
   */
  const samePayment = (row: PaymentRow, input: CreatePaymentInput): boolean =>
    row.userId === input.userId &&
    row.direction === input.direction &&
    row.method === input.method &&
    row.currency === input.currency &&
    toDecimal(row.amount).eq(toDecimal(input.amount)) &&
    JSON.stringify(row.destination ?? null) === JSON.stringify(input.destination ?? null);

  const createIdempotent = async (
    input: CreatePaymentInput,
  ): Promise<{ payment: PaymentRow; replayed: boolean } | { conflict: true }> => {
    const key = input.idempotencyKey ?? null;
    if (key) {
      const existing = await repo.findByIdempotencyKey(key);
      if (existing) {
        if (!samePayment(existing, input)) return { conflict: true };
        return { payment: existing, replayed: true };
      }
    }
    try {
      return { payment: await repo.create(input), replayed: false };
    } catch (err) {
      // The unique constraint is the real arbiter when two requests race.
      if (key && (err as { code?: string }).code === "23505") {
        const existing = await repo.findByIdempotencyKey(key);
        if (existing) {
          if (!samePayment(existing, input)) return { conflict: true };
          return { payment: existing, replayed: true };
        }
      }
      throw err;
    }
  };

  /** Release a provisional debit that was posted before the withdrawal row was created.
   *  Refunds the player's balance via a wallet credit under the same payment id.
   */
  const releaseProvisionalDebit = async (
    paymentId: string,
    amount: string,
    userId: string,
    req: FastifyRequest,
  ): Promise<boolean> => {
    if (!deps.wallet) return false;
    try {
      const restored = await deps.wallet.credit({
        userId,
        amount: normaliseAmount(amount),
        type: "withdrawal_reversal",
        referenceType: "payment",
        referenceId: paymentId,
        idempotencyKey: withdrawalReversalKey(paymentId),
      });
      if (!restored) req.log.error({ paymentId }, "provisional withdrawal debit could not be restored");
      return restored;
    } catch (err) {
      req.log.error({ err, paymentId }, "provisional withdrawal debit could not be restored");
      return false;
    }
  };

  app.get("/health", async () => ({ status: "ok", service: "payment" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.listByStatus("pending", 1);
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---- POST /v1/payments/deposit/crypto ----
  app.post<{ Body: { coin?: string; network?: string; idempotencyKey?: string } }>(
    "/v1/payments/deposit/crypto",
    { preHandler: requireUser },
    async (req, reply) => {
      const body = req.body ?? {};
      const resolved = resolveNetwork(String(body.coin ?? ""), String(body.network ?? ""));
      if (!resolved) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported coin or network");
      }
      const resolvedKey = resolveIdempotencyKey(req, body.idempotencyKey);
      if (resolvedKey.invalid) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `idempotencyKey must be at most ${IDEMPOTENCY_KEY_MAX} characters`);
      }
      const idempotencyKey = resolvedKey.key;
      const baseInput: CreatePaymentInput = {
        userId: req.payment!.userId,
        direction: "deposit",
        method: "crypto",
        currency: resolved.coin,
        amount: "0", // the real amount arrives with the confirmed tx
        status: "pending",
        provider: "crypto",
        idempotencyKey,
      };
      // Check before allocating: a retry must not burn a new derived address
      // just to discover that the payment already exists.
      if (idempotencyKey) {
        const existing = await repo.findByIdempotencyKey(idempotencyKey);
        if (existing) {
          if (!samePayment(existing, baseInput)) {
            return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to a different payment");
          }
          const address = existing.cryptoAddress ?? "";
          return reply.code(201).send(
            success(
              {
                paymentId: existing.id,
                address,
                qrData: `${resolved.coin}:${resolved.network}:${address}`,
                requiredConfirmations: required[canonicalNetwork(resolved.network)] ?? 3,
                expiresInSeconds: 3600,
              },
              reqId(req),
            ),
          );
        }
      }

      // One locked step: reserve the index, derive the address from it, and store
      // it. Splitting these is the race that handed two concurrent deposits the
      // same address, which the unique constraint then turned into an unhandled 500.
      const { address } = await repo.allocateAddress(
        { userId: req.payment!.userId, ...resolved },
        (index) => deriveDepositAddress(req.payment!.userId, resolved.coin, resolved.network, index, seed),
      );

      const created = await createIdempotent({ ...baseInput, cryptoAddress: address });
      if ("conflict" in created) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to a different payment");
      }
      const payment = created.payment;
      const issuedAddress = payment.cryptoAddress ?? address;
      return reply.code(created.replayed ? 200 : 201).send(
        success(
          {
            paymentId: payment.id,
            address: issuedAddress,
            // QR payload: coin + network + address, so a wallet can pre-fill
            qrData: `${resolved.coin}:${resolved.network}:${issuedAddress}`,
            requiredConfirmations: required[canonicalNetwork(resolved.network)] ?? 3,
            expiresInSeconds: 3600,
          },
          reqId(req),
        ),
      );
    },
  );

  // ---- POST /v1/payments/deposit/fiat ----
  app.post<{ Body: { amount?: string; currency?: string; provider?: string; idempotencyKey?: string } }>(
    "/v1/payments/deposit/fiat",
    { preHandler: requireUser },
    async (req, reply) => {
      const body = req.body ?? {};
      const amount = normaliseAmount(String(body.amount ?? "0"));
      if (!isPositiveAmount(amount)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "amount must be positive");
      }
      const provider = resolveFiatProvider(body.provider ?? "p2p");
      if (!provider) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported fiat provider");
      }
      const resolvedKey = resolveIdempotencyKey(req, body.idempotencyKey);
      if (resolvedKey.invalid) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `idempotencyKey must be at most ${IDEMPOTENCY_KEY_MAX} characters`);
      }
      const created = await createIdempotent({
        userId: req.payment!.userId,
        direction: "deposit",
        method: "fiat",
        currency: String(body.currency ?? "INR").toUpperCase(),
        amount,
        status: "pending",
        provider,
        idempotencyKey: resolvedKey.key,
      });
      if ("conflict" in created) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to a different payment");
      }
      const payment = created.payment;
      return reply.code(created.replayed ? 200 : 201).send(

        success(
          {
            paymentId: payment.id,
            // the provider page is opened in the in-app browser (APK prompt)
            redirectUrl: `https://pay.${provider}.example/checkout/${payment.id}`,
          },
          reqId(req),
        ),
      );
    },
  );

  // ---- POST /v1/payments/withdraw ----
  app.post<{ Body: { method?: string; amount?: string; currency?: string; destination?: Record<string, unknown>; idempotencyKey?: string } }>(
    "/v1/payments/withdraw",
    { preHandler: requireUser },
    async (req, reply) => {
      const body = req.body ?? {};
      const amount = normaliseAmount(String(body.amount ?? "0"));
      if (!isPositiveAmount(amount)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "amount must be positive");
      }
      if (!body.destination || typeof body.destination !== "object") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "destination is required");
      }
      const method = body.method === "fiat" ? "fiat" : "crypto";
      const currency = String(body.currency ?? "INR").toUpperCase();
      const resolvedKey = resolveIdempotencyKey(req, body.idempotencyKey);
      if (resolvedKey.invalid) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `idempotencyKey must be at most ${IDEMPOTENCY_KEY_MAX} characters`);
      }
      // A withdrawal takes real money. Without a caller-owned key a retry after
      // a lost response creates a second payment and a second wallet debit.
      // Deposits can derive their key from the created row; withdrawals cannot.
      if (!resolvedKey.key) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "idempotencyKey is required for withdrawals");
      }
      const idempotencyKey = resolvedKey.key;
      const expectedInput: CreatePaymentInput = {
        userId: req.payment!.userId,
        direction: "withdrawal",
        method,
        currency,
        amount,
        status: "awaiting_approval",
        provider: method,
        destination: body.destination ?? null,
        idempotencyKey,
      };

      // A retry must not be scored, debited or created again. Do this before
      // any wallet call so a replay of a request whose first response was lost
      // has no side effects.
      if (idempotencyKey) {
        const existing = await repo.findByIdempotencyKey(idempotencyKey);
        if (existing) {
          if (!samePayment(existing, expectedInput)) {
            return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to a different payment");
          }
          return reply.code(200).send(
            success(
              {
                paymentId: existing.id,
                status: existing.status,
                requiresApproval: existing.status === "awaiting_approval" || existing.status === "awaiting_second_approval",
              },
              reqId(req),
            ),
          );
        }
      }

      // Real risk context. The previous constants made every withdrawal score
      // "auto", so the hold/freeze branches were dead code. Read the actual
      // balance and the player's recent history; if the balance cannot be read,
      // never auto-approve.
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const [balance, withdrawalStats, depositedLast30d] = await Promise.all([
        deps.wallet ? deps.wallet.balance(req.payment!.userId).catch(() => null) : Promise.resolve(null),
        repo.withdrawalStats(req.payment!.userId, since24h),
        repo.depositedSince(req.payment!.userId, since30d),
      ]);
      const risk = scoreWithdrawal({
        amount,
        balance: balance ?? "0",
        withdrawalsLast24h: withdrawalStats.count,
        withdrawnLast24h: withdrawalStats.total,
        depositedLast30d,
        deviceAccountCount: 1,
        accountDeviceCount: 1,
        winStreak: 0,
        isNewAccount: false,
      });
      // risk band overrides the threshold decision
      let status: PaymentStatus =
        risk.band === "freeze"
          ? "rejected"
          : risk.band === "hold"
            ? "awaiting_approval"
            : withdrawalStatus(amount, env.WITHDRAW_REVIEW_THRESHOLD);
      // Without a balance the amount-relative signal cannot be evaluated, so a
      // human must look at it rather than the service guessing it is safe.
      if (status === "approved" && balance === null) status = "awaiting_approval";

      /**
       * A withdrawal approved on request is charged here, before the response.
       *
       * Auto-approved means no human looked at it, so nobody downstream will ever take the
       * money. Leaving it to the review stage meant every below-threshold withdrawal was
       * approved and never charged -- the balance a player sees never fell, however many
       * they had paid out.
       *
       * Charged *before* the row is written so a later failure leaves no approved withdrawal
       * the operator might pay out against a balance that was never touched. The debit key
       * is derived from the caller's required idempotency key, so a lost-response retry
       * resolves to the same wallet move and cannot charge twice.
       */
      let provisional: { paymentId: string; replayed: boolean } | null = null;
      if (isAutoApproved(status)) {
        if (!deps.wallet) {
          return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet not configured");
        }
        // Allocate the payment id up front so the ledger movement can
        // reference the row it pays for. walletDebitSchema requires
        // referenceType and a uuid referenceId; omitting them made the real
        // wallet reject every withdrawal debit with 400.
        const paymentId = randomUUID();
        const taken = await deps.wallet.debit({
          userId: req.payment!.userId,
          amount,
          type: "withdrawal",
          referenceType: "payment",
          referenceId: paymentId,
          idempotencyKey: withdrawalDebitKey(`requested:${idempotencyKey}`),
        });
        if (!taken.ok) {
          // the money stays with the player and no withdrawal is recorded, so this cannot
          // become a "withdrawal approved" row an operator would pay out
          return deny(reply, 422, taken.code ?? ERROR_CODES.INSUFFICIENT_FUNDS, taken.message ?? "withdrawal could not be taken");
        }
        // Only a debit this request actually posted is ours to release. If the
        // wallet replayed an earlier movement (same caller idempotency key),
        // reversing it would take money from the withdrawal that posted it.
        provisional = { paymentId, replayed: taken.replayed === true };
        expectedInput.id = paymentId;
      }
      let created: Awaited<ReturnType<typeof createIdempotent>>;
      try {
        created = await createIdempotent({ ...expectedInput, status });
      } catch (err) {
        // A database failure after the provisional debit must not strand the
        // player's money under a payment id that was never persisted.
        if (provisional && !provisional.replayed) {
          const persisted = await repo.findById(provisional.paymentId).catch(() => null);
          if (!persisted) {
            await releaseProvisionalDebit(provisional.paymentId, amount, req.payment!.userId, req);
          }
        }
        throw err;
      }
      if ("conflict" in created) {
        // The key belongs to a different payment, so this withdrawal is
        // refused. Return a debit we posted ourselves rather than leaving the
        // player charged for a withdrawal that does not exist.
        if (provisional && !provisional.replayed) {
          const persisted = await repo.findById(provisional.paymentId).catch(() => null);
          if (!persisted) {
            await releaseProvisionalDebit(provisional.paymentId, amount, req.payment!.userId, req);
          }
        }
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "idempotency key belongs to a different payment");
      }
      const payment = created.payment;
      // The debit above used the request key, so a concurrent winner may have
      // already created the row. Returning the winner's row is the replay.
      return reply.code(created.replayed ? 200 : 201).send(
        success(
          {
            paymentId: payment.id,
            status: payment.status,
            // the wallet debit happens on approval, not here, so a rejected
            // withdrawal never takes the money out of the balance
            requiresApproval:
              payment.status === "awaiting_approval" || payment.status === "awaiting_second_approval",
          },
          reqId(req),
        ),
      );
    },
  );

  // ---- GET /v1/payments/:id ----
  app.get<{ Params: { id: string } }>("/v1/payments/:id", { preHandler: requireUser }, async (req, reply) => {
    /**
     * A path segment that is not a UUID cannot name a payment. Without this guard
     * `GET /v1/payments/methods` (or any typo) reached Postgres and returned 500
     * `invalid input syntax for type uuid` instead of a clean 404 -- the same
     * "do not confirm existence" answer a stranger's id gets.
     */
    if (!UUID_RE.test(req.params.id)) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
    }
    const row = await repo.findById(req.params.id);
    // 404 rather than 403 for someone else's payment: do not confirm it exists
    if (!row || row.userId !== req.payment!.userId) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
    }
    return reply.code(200).send(success(publicPayment(row), reqId(req)));
  });

  // ---- GET /v1/payments ----
  app.get("/v1/payments", { preHandler: requireUser }, async (req, reply) => {
    const query = req.query as { limit?: string; offset?: string };
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 20) || 20));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const rows = await repo.listByUser(req.payment!.userId, limit, offset);
    return reply.code(200).send(success({ items: rows.map(publicPayment), limit, offset }, reqId(req)));
  });

  // ---- POST /v1/payments/webhook/crypto ----
  // Public route (no JWT): the provider calls it. Authenticated by HMAC instead.
  app.post("/v1/payments/webhook/crypto", async (req, reply) => {
    // the bytes the provider sent, not a re-serialisation of what we parsed
    const raw = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const signature = headerString(req.headers, "x-signature") ?? headerString(req.headers, "x-provider-signature");
    if (!verifyWebhookSignature(raw, signature, env.CRYPTO_WEBHOOK_SECRET)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid webhook signature");
    }
    const body = req.body as {
      eventId?: string;
      paymentId?: string;
      address?: string;
      txHash?: string;
      amount?: string;
      confirmations?: number;
      network?: string;
    };
    if (!body.eventId) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "eventId is required");
    }
    // providers retry; the unique event id makes a replay a no-op
    const fresh = await repo.recordWebhook({
      provider: "crypto",
      eventId: body.eventId,
      payload: body as Record<string, unknown>,
    });
    if (!fresh) {
      return reply.code(200).send(success({ processed: false, reason: "duplicate_event" }, reqId(req)));
    }

    const row = body.paymentId ? await repo.findById(body.paymentId) : null;
    if (!row) return reply.code(200).send(success({ processed: false, reason: "unknown_payment" }, reqId(req)));
    // A signed webhook still names its target, so it must name a crypto
    // deposit. Without these checks a crypto event could confirm and credit a
    // fiat deposit -- or even a withdrawal -- just by knowing its id.
    if (row.direction !== "deposit" || row.method !== "crypto") {
      req.log.warn({ paymentId: row.id, direction: row.direction, method: row.method }, "crypto webhook for a non-crypto deposit");
      return reply.code(200).send(success({ processed: false, reason: "wrong_payment_type" }, reqId(req)));
    }
    if (row.status !== "pending" && row.status !== "confirmed") {
      return reply.code(200).send(success({ processed: false, reason: `payment_${row.status}` }, reqId(req)));
    }
    const wasConfirmed = row.status === "confirmed";

    /**
     * The funds have to have arrived at the address we issued for *this* payment.
     *
     * Every deposit gets its own derived address, so a provider reporting a different one
     * is describing money that arrived somewhere else -- and crediting it would bank a
     * deposit the player may never have sent, against an address we never handed them.
     *
     * Only an actual mismatch is refused. `depositAddressMatches` returns null
     * when either side is absent: a provider that does not report an address in
     * a given event cannot be refused on a field it never sent (absence is not
     * a mismatch), and the integration suite pins that contract. Refusing on
     * null would silently stop credits from such providers, which is worse
     * than the narrow mismatch this guard exists to catch.
     *
     * Answered 200 and not credited, deliberately: a webhook receiver that answers anything
     * else is retried, and retrying this forever cannot fix it. The event is already recorded
     * above, so the mismatch is on record for reconciliation.
     */
    if (depositAddressMatches(row.cryptoAddress, body.address) === false) {
      req.log.error(
        { paymentId: row.id, issued: row.cryptoAddress, reported: body.address },
        "deposit address does not match the address issued for this payment",
      );
      return reply.code(200).send(
        success({ processed: false, credited: false, reason: "address_mismatch" }, reqId(req)),
      );
    }

    const confirmations = Number(body.confirmations ?? 0);
    const network = String(body.network ?? "").toUpperCase();
    // store progress even below the threshold so the client can show n/N
    const enough = isFullyConfirmed(confirmations, network, required);
    /**
     * Credit what actually arrived, and say so when that is not what was asked for.
     *
     * The provider's figure is the money that exists, so it is the one credited -- capping at
     * the requested amount would silently absorb an overpayment, which is worse than the
     * alternative. But a difference between what a player asked for and what arrived is a
     * real reconciliation item, and it was previously invisible: nothing compared the two,
     * so an overpayment was banked and never noticed by anyone.
     */
    const amount = normaliseAmount(String(body.amount ?? row.amount));
    if (!isPositiveAmount(amount)) {
      return reply.code(200).send(success({ processed: false, reason: "invalid_amount" }, reqId(req)));
    }
    if (!toDecimal(amount).eq(toDecimal(row.amount))) {
      req.log.warn(
        { paymentId: row.id, requested: row.amount, received: amount },
        "deposit amount differs from the amount requested",
      );
    }
    if (!enough) {
      // A provider can deliver an older confirmation event after a later one
      // already confirmed the deposit. Never move a confirmed payment back to
      // pending, or a duplicate credit would become possible.
      if (!wasConfirmed) {
        // Persist progress (including the reported amount) so a later event -- or
        // risk scoring -- reads the same figure the provider reported.
        await repo.setStatus(row.id, "pending", { txHash: body.txHash, confirmations, amount });
      }
      return reply.code(200).send(success({ processed: true, credited: false, confirmations }, reqId(req)));
    }

    // final state first, then credit: a crash between them leaves a confirmed
    // payment that the reconciliation pass can finish, never a wallet credit
    // with no record of it. The amount returned by the UPDATE is authoritative:
    // publishing the local webhook value left `payments.amount` at 0 and made
    // depositedSince (and therefore turnover scoring) always see zero.
    const confirmed = await repo.setStatus(row.id, "confirmed", { txHash: body.txHash, confirmations, amount });
    const storedAmount = confirmed?.amount ?? amount;
    if (!wasConfirmed) await publishConfirmed({ ...row, amount: storedAmount }, storedAmount);
    if (!deps.wallet) {
      return reply.code(200).send(success({ processed: true, credited: false, reason: "wallet_not_configured" }, reqId(req)));
    }
    const credited = await deps.wallet.credit({
      userId: row.userId,
      amount: storedAmount,
      type: "deposit",
      referenceType: "payment",
      referenceId: row.id,
      idempotencyKey: walletCreditKey(row.id),
    });
    return reply.code(200).send(success({ processed: true, credited, confirmations }, reqId(req)));
  });

  // ---- POST /v1/payments/webhook/fiat ----
  app.post("/v1/payments/webhook/fiat", async (req, reply) => {
    // the bytes the provider sent, not a re-serialisation of what we parsed
    const raw = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const signature = headerString(req.headers, "x-signature") ?? headerString(req.headers, "x-provider-signature");
    if (!verifyWebhookSignature(raw, signature, env.FIAT_WEBHOOK_SECRET)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid webhook signature");
    }
    const body = req.body as { eventId?: string; paymentId?: string; status?: string; providerRef?: string };
    if (!body.eventId) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "eventId is required");
    }
    const fresh = await repo.recordWebhook({
      provider: "fiat",
      eventId: body.eventId,
      payload: body as Record<string, unknown>,
    });
    if (!fresh) {
      return reply.code(200).send(success({ processed: false, reason: "duplicate_event" }, reqId(req)));
    }
    const row = body.paymentId ? await repo.findById(body.paymentId) : null;
    if (!row) return reply.code(200).send(success({ processed: false, reason: "unknown_payment" }, reqId(req)));
    // A fiat webhook may only settle a fiat deposit. Previously it accepted any
    // payment id, so a signed provider event could confirm a withdrawal or a
    // crypto deposit and, for `confirmed`, credit the wallet again.
    if (row.direction !== "deposit" || row.method !== "fiat") {
      req.log.warn({ paymentId: row.id, direction: row.direction, method: row.method }, "fiat webhook for a non-fiat deposit");
      return reply.code(200).send(success({ processed: false, reason: "wrong_payment_type" }, reqId(req)));
    }
    if (!isPaymentStatus(body.status) || !DEPOSIT_STATUSES.includes(body.status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unknown deposit status");
    }
    if (row.status !== "pending" && row.status !== "confirmed") {
      return reply.code(200).send(success({ processed: false, reason: `payment_${row.status}` }, reqId(req)));
    }
    // A late or duplicated event must not move a confirmed deposit backwards
    // (or re-credit it through a new event id).
    if (row.status === "confirmed" && body.status !== "confirmed") {
      return reply.code(200).send(success({ processed: false, reason: "already_confirmed" }, reqId(req)));
    }
    const newlyConfirmed = body.status === "confirmed" && row.status !== "confirmed";
    const updated = await repo.setStatus(row.id, body.status, { providerRef: body.providerRef });
    if (newlyConfirmed && deps.wallet) {
      await deps.wallet.credit({
        userId: row.userId,
        amount: row.amount,
        type: "deposit",
        referenceType: "payment",
        referenceId: row.id,
        idempotencyKey: walletCreditKey(row.id),
      });
    }
    if (newlyConfirmed && updated) await publishConfirmed(updated, updated.amount);
    return reply.code(200).send(success({ processed: true, status: updated?.status }, reqId(req)));
  });

  // ---- internal, called by the admin risk service ----
  app.get("/internal/payments", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const query = req.query as { status?: string; limit?: string };
    const status = query.status;
    if (!isPaymentStatus(status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status is required");
    }
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50) || 50));
    const rows = await repo.listByStatus(status, limit);
    return reply.code(200).send(success({ items: rows.map(publicPayment) }, reqId(req)));
  });

  app.get<{ Params: { id: string } }>("/internal/payments/:id", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    if (!UUID_RE.test(req.params.id)) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
    }
    const row = await repo.findById(req.params.id);
    if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
    return reply.code(200).send(success({ payment: publicPayment(row) }, reqId(req)));
  });

  app.post<{ Params: { id: string }; Body: { decision?: string; adminId?: string } }>(
    "/internal/payments/:id/review",
    async (req, reply) => {
      if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      }
      const decision = req.body?.decision;
      if (decision !== "approved" && decision !== "rejected") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "decision must be approved or rejected");
      }
      let row = await repo.findById(req.params.id);
      if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
      if (row.direction !== "withdrawal") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "only withdrawals are reviewed");
      }

      const adminId = req.body?.adminId;
      if (decision === "approved" && !adminId) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "adminId is required to approve a withdrawal");
      }

      // Dual-control: rejection only needs one approver. The conditional
      // update is the claim, so an approval racing a rejection cannot overwrite
      // the decision that actually committed.
      if (decision === "rejected") {
        const updated = await repo.claimRejection(row.id, adminId ?? null);
        if (updated) return reply.code(200).send(success({ status: updated.status }, reqId(req)));
        row = await repo.findById(row.id);
        if (row?.status === "rejected") {
          return reply.code(200).send(success({ status: "rejected" }, reqId(req)));
        }
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, `withdrawal is already ${row?.status ?? "gone"}`);
      }

      /**
       * Only a withdrawal that is still awaiting review can be decided. The
       * claims below repeat that predicate in SQL, so two concurrent clicks
       * cannot both act on the same stale read.
       */
      if (row.status === "awaiting_approval") {
        const first = await repo.claimFirstApproval(row.id, adminId!);
        if (first) {
          return reply.code(200).send(success({ status: "awaiting_second_approval", requiresSecondApproval: true }, reqId(req)));
        }
        // Another admin may have won the first approval while we were reading.
        // If it was our own repeated click, answer idempotently; otherwise the
        // current state decides whether this call can be the second approval.
        row = await repo.findById(row.id);
        if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
        if (row.status === "awaiting_second_approval" && row.firstApproverId === adminId) {
          return reply.code(200).send(success({ status: row.status, requiresSecondApproval: true }, reqId(req)));
        }
        if (row.status === "approved") return reply.code(200).send(success({ status: row.status }, reqId(req)));
        if (row.status !== "awaiting_second_approval") {
          return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, `withdrawal is already ${row.status}`);
        }
      }

      if (row.status !== "awaiting_second_approval") {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, `withdrawal is already ${row.status}`);
      }
      if (row.firstApproverId === adminId) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "second approver must differ from first");
      }

      // Claim the second slot before charging. A concurrent second approval
      // then cannot both debit; only the winner reaches the wallet call.
      const claimed = await repo.claimSecondApproval(row.id, adminId!);
      if (claimed) {
        row = claimed;
      } else {
        row = await repo.findById(row.id);
        if (row?.status === "approved") {
          return reply.code(200).send(success({ status: "approved" }, reqId(req)));
        }
        // A second approval only retries when the previous attempt claimed but
        // could not finish (for example the wallet call failed after the claim).
        // Anything else means another approver owns the transition.
        if (!(row?.status === "awaiting_second_approval" && row.secondApproverId === adminId)) {
          return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "another approver already claimed this withdrawal");
        }
      }

      if (!deps.wallet) {
        await repo.releaseSecondApproval(row.id, adminId!);
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet not configured");
      }
      const taken = await deps.wallet.debit({
        userId: row.userId,
        amount: row.amount,
        type: "withdrawal",
        referenceType: "payment",
        referenceId: row.id,
        idempotencyKey: withdrawalDebitKey(row.id),
      });
      if (!taken.ok) {
        await repo.releaseSecondApproval(row.id, adminId!);
        return deny(reply, 422, taken.code ?? ERROR_CODES.INSUFFICIENT_FUNDS, taken.message ?? "withdrawal could not be taken");
      }
      const updated = await repo.finalizeApproval(row.id, adminId!);
      if (!updated) {
        const current = await repo.findById(row.id);
        if (current?.status === "approved") return reply.code(200).send(success({ status: "approved" }, reqId(req)));
        /**
         * The debit has committed, so the player's money is already gone even though
         * no approval transition owns it. Reverse it through the wallet -- the only
         * balance writer -- under a key derived from the payment id, then park the
         * payment in a terminal reconciliation state. Keeping `second_approver_id`
         * intact preserves the evidence of who claimed the withdrawal; a terminal
         * status stops another approver from trying to settle it again.
         *
         * `withdrawal_reversal` is a release movement: the wallet deliberately does
         * not run the responsible-gaming gate on reversals, so a newly excluded
         * player cannot have an already-debited withdrawal trapped in limbo.
         */
        let reversed: boolean;
        try {
          reversed = await deps.wallet.credit({
            userId: row.userId,
            amount: normaliseAmount(row.amount),
            type: "withdrawal_reversal",
            referenceType: "payment",
            referenceId: row.id,
            idempotencyKey: withdrawalReversalKey(row.id),
          });
        } catch (err) {
          reversed = false;
          req.log.error({ err, paymentId: row.id }, "withdrawal reversal could not be posted");
        }
        try {
          await repo.setStatus(row.id, "needs_reconciliation");
        } catch (err) {
          req.log.error({ err, paymentId: row.id }, "could not mark unreconcilable withdrawal");
        }
        req.log.error(
          { paymentId: row.id, adminId, reversalPosted: reversed },
          "withdrawal debited but approval state did not finalize",
        );
        return deny(reply, 500, ERROR_CODES.INTERNAL_ERROR, "withdrawal debited but approval state did not finalize");
      }
      return reply.code(200).send(success({ status: updated.status }, reqId(req)));
    },
  );

  return app;
}

/**
 * Validate payment gateway configuration before registering routes.
 *
 * Item 9 — Financial Regulation: Payment gateway licensing compliance.
 *
 * Real-money payment processing requires provider-specific webhook secrets
 * and a configured wallet service. Missing configuration is logged as a
 * warning in development/test and rejected as a hard error in production
 * to prevent silently processing payments without proper gateway
 * configuration.
 */
function validatePaymentGatewayConfig(env: PaymentEnv): void {
  const problems: string[] = [];

  if (!env.CRYPTO_WEBHOOK_SECRET) {
    problems.push(
      "CRYPTO_WEBHOOK_SECRET is not set — crypto deposit webhooks cannot be verified. " +
        "Obtain the webhook secret from your licensed crypto payment provider.",
    );
  }
  if (!env.FIAT_WEBHOOK_SECRET) {
    problems.push(
      "FIAT_WEBHOOK_SECRET is not set — fiat deposit webhooks cannot be verified. " +
        "Obtain the webhook secret from your licensed fiat payment provider.",
    );
  }
  if (!env.WALLET_URL) {
    problems.push(
      "WALLET_URL is not set — deposits cannot be credited and withdrawals cannot " +
        "be debited without a configured wallet service.",
    );
  }

  if (problems.length === 0) return;

  const message = [
    "Payment gateway configuration incomplete:",
    ...problems.map((p) => `  - ${p}`),
    "",
    "See docs/legal/payment-gateway-compliance.md for licensing requirements.",
    "Real-money payment processing is blocked until all required configuration is set.",
  ].join("\n");

  if (env.NODE_ENV === "production") {
    throw new Error(message);
  }

  // Development/test: warn but do not block.
  console.warn(message);
}
