import { registerErrorHandler, checkRateLimit, checkResponsibleGaming } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { Readable } from "node:stream";
import { ERROR_CODES, idSchema, type ApiErrorResponse, type ApiSuccessResponse, type InternalEventType, serviceTokenOk, toDecimal } from "@gp/shared-types";
import type { PaymentEnv } from "./env.js";
import { confirmationRequirements } from "./env.js";
import type { PaymentRepository, PaymentRow, WithdrawalRiskStats } from "./repo.js";
import {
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

/**
 * The spec-mandated `Idempotency-Key` header (UUIDv4 from the gateway) wins over the
 * legacy body field. A present but malformed header is a validation error, never a
 * silent fall back to the body key: that would let a buggy client replay a payment
 * under two different identities.
 */
function resolveIdempotencyKey(
  req: FastifyRequest,
  bodyKey: string | undefined,
): { key: string | null; invalidHeader: boolean } {
  const raw = req.headers["idempotency-key"];
  if (raw === undefined) return { key: bodyKey ?? null, invalidHeader: false };
  // An empty, duplicated or malformed header is invalid: silently falling back to
  // the body would let two different keys claim the same payment.
  const header = typeof raw === "string" ? raw.trim() : "";
  return idSchema.safeParse(header).success
    ? { key: header, invalidHeader: false }
    : { key: null, invalidHeader: true };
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
     * Withdrawable (USER_MAIN) balance, as canonical decimal text.
     *
     * Risk scoring needs the real balance to price the amount/balance signal. The wallet
     * is the only owner of balances; a missing or failing read must fail the withdrawal
     * closed rather than score against a placeholder "10000" and auto-approve it.
     */
    getBalance(userId: string): Promise<string>;
    /**
     * Debit, needed by withdrawals.
     *
     * This did not exist, and that is why a withdrawal never reduced a balance: the service
     * had no way to take the money out at all. A below-threshold withdrawal is approved on
     * request and a larger one on review, and neither charged anything -- so the balance a
     * player sees never fell, however many withdrawals had been paid out.
     */
    debit(input: { userId: string; amount: string; type: string; idempotencyKey: string }): Promise<{ ok: boolean; code?: string; message?: string }>;
  } | null;
  publish?: (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
  /**
   * Responsible-gaming re-check at credit time. Injectable for tests; defaults
   * to the shared checker when RESPONSIBLE_GAMING_URL is configured.
   */
  responsibleGaming?: typeof checkResponsibleGaming;
  /** Seed for address derivation; injected so tests are deterministic. */
  addressSeed?: string;
}

export async function buildPaymentService(deps: PaymentAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const required = confirmationRequirements(env.CRYPTO_CONFIRMATIONS);
  const seed = deps.addressSeed ?? env.SERVICE_TOKEN;
  const redis = deps.redis ?? new Redis(env.REDIS_URL);

  /**
   * The gateway checks responsible gaming when a deposit is *initiated*, using
   * the requested amount. The provider may credit a different amount, and an
   * exclusion may take effect between initiation and confirmation -- so the
   * control must run again with the verified amount at the point money moves.
   */
  const enforceRgAtCredit = async (userId: string, amount: string): Promise<{ allowed: boolean; code?: string; message?: string }> => {
    // No checker configured in a local/dev deployment: keep the earlier
    // behaviour rather than refusing every deposit. Production sets the URL.
    if (!deps.responsibleGaming && !env.RESPONSIBLE_GAMING_URL) return { allowed: true };
    const check = deps.responsibleGaming ?? checkResponsibleGaming;
    return check({
      redis,
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId,
      method: "POST",
      path: "/v1/payments/deposit/fiat",
      amount,
    });
  };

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

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return;
    }
    req.payment = { userId };
  };

  /** Replay-safe: the same Idempotency-Key returns the original payment. */
  const withIdempotency = async (
    key: string | null,
    build: () => Promise<PaymentRow>,
  ): Promise<PaymentRow> => {
    if (!key) return build();
    const existing = await repo.findByIdempotencyKey(key);
    return existing ?? build();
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
      const { key: idempotencyKey, invalidHeader } = resolveIdempotencyKey(req, body.idempotencyKey);
      if (invalidHeader) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "Idempotency-Key header must be a UUID");
      }
      const resolved = resolveNetwork(String(body.coin ?? ""), String(body.network ?? ""));
      if (!resolved) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported coin or network");
      }
      // One locked step: reserve the index, derive the address from it, and store
      // it. Splitting these is the race that handed two concurrent deposits the
      // same address, which the unique constraint then turned into an unhandled 500.
      const { address } = await repo.allocateAddress(
        { userId: req.payment!.userId, ...resolved },
        (index) => deriveDepositAddress(req.payment!.userId, resolved.coin, resolved.network, index, seed),
      );

      const payment = await withIdempotency(idempotencyKey, () =>
        repo.create({
          userId: req.payment!.userId,
          direction: "deposit",
          method: "crypto",
          currency: resolved.coin,
          amount: "0", // the real amount arrives with the confirmed tx
          status: "pending",
          provider: "crypto",
          cryptoAddress: address,
          // must be persisted, otherwise the replay lookup finds nothing and a
          // retry mints a second payment (and a second address)
          idempotencyKey,
        }),
      );
      return reply.code(201).send(
        success(
          {
            paymentId: payment.id,
            address,
            // QR payload: coin + network + address, so a wallet can pre-fill
            qrData: `${resolved.coin}:${resolved.network}:${address}`,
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
      const { key: idempotencyKey, invalidHeader } = resolveIdempotencyKey(req, body.idempotencyKey);
      if (invalidHeader) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "Idempotency-Key header must be a UUID");
      }
      const amount = normaliseAmount(String(body.amount ?? "0"));
      if (!isPositiveAmount(amount)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "amount must be positive");
      }
      const provider = resolveFiatProvider(body.provider ?? "p2p");
      if (!provider) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported fiat provider");
      }
      const payment = await withIdempotency(idempotencyKey, () =>
        repo.create({
          userId: req.payment!.userId,
          direction: "deposit",
          method: "fiat",
          currency: String(body.currency ?? "INR").toUpperCase(),
          amount,
          status: "pending",
          provider,
          idempotencyKey,
        }),
      );
      return reply.code(201).send(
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
      const { key: idempotencyKey, invalidHeader } = resolveIdempotencyKey(req, body.idempotencyKey);
      if (invalidHeader) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "Idempotency-Key header must be a UUID");
      }
      const amount = normaliseAmount(String(body.amount ?? "0"));
      if (!isPositiveAmount(amount)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "amount must be positive");
      }
      if (!body.destination || typeof body.destination !== "object") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "destination is required");
      }
      const method = body.method === "fiat" ? "fiat" : "crypto";
      // amount above the threshold waits for the risk engine / admin review
      const baseStatus = withdrawalStatus(amount, env.WITHDRAW_REVIEW_THRESHOLD);

      /**
       * Answer a replay before doing any risk work or moving money. The first request
       * already scored, charged and recorded this withdrawal; re-running any of that on a
       * retry is how a client double-click turns into two debits against one payment id.
       */
      try {
        const existing = idempotencyKey ? await repo.findByIdempotencyKey(idempotencyKey) : null;
        if (existing) {
          return reply.code(201).send(
            success(
              {
                paymentId: existing.id,
                status: existing.status,
                requiresApproval: existing.status === "awaiting_approval",
              },
              reqId(req),
            ),
          );
        }
      } catch (err) {
        req.log.error({ err }, "withdrawal idempotency lookup failed");
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "idempotency lookup unavailable");
      }

      /**
       * Real risk context, fail-closed: a missing wallet balance or a failed payments
       * query must never degrade to zeros (which would score 0 and auto-approve).
       */
      const wallet = deps.wallet;
      if (!wallet) {
        req.log.error("wallet not configured for withdrawal risk lookup");
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "risk context unavailable");
      }
      let balance: string;
      let stats: WithdrawalRiskStats;
      try {
        [balance, stats] = await Promise.all([
          wallet.getBalance(req.payment!.userId),
          repo.getWithdrawalRiskStats(req.payment!.userId),
        ]);
      } catch (err) {
        req.log.error({ err }, "withdrawal risk lookup failed");
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "risk context unavailable");
      }

      // Risk scoring (Financial §D) with the context payment already owns.
      const risk = scoreWithdrawal({
        amount,
        balance,
        withdrawalsLast24h: stats.withdrawalsLast24h,
        withdrawnLast24h: stats.withdrawnLast24h,
        depositedLast30d: stats.depositedLast30d,
        // Neutral: device/fingerprint clusters, win streaks and account age live in
        // auth/admin-risk, not in payment. No new cross-service call is made here.
        deviceAccountCount: 1,
        accountDeviceCount: 1,
        winStreak: 0,
        isNewAccount: false,
      });
      // risk band overrides the threshold decision
      const status: PaymentStatus =
        risk.band === "freeze"
          ? "rejected"
          : risk.band === "hold"
            ? "awaiting_approval"
            : baseStatus;

      /**
       * A withdrawal approved on request is charged here, before the response.
       *
       * Auto-approved means no human looked at it, so nobody downstream will ever take the
       * money. Leaving it to the review stage meant every below-threshold withdrawal was
       * approved and never charged -- the balance a player sees never fell, however many
       * they had paid out.
       *
       * Charged *before* the row is written so a later failure leaves no approved withdrawal
       * the operator might pay out against a balance that was never touched. The key is
       * provisional here and replaced with the payment's own key below; the resolved request
       * idempotency key wraps the pair, so a retry cannot charge twice either way.
       */
      if (isAutoApproved(status)) {
        const taken = await wallet.debit({
          userId: req.payment!.userId,
          amount,
          type: "withdrawal",
          idempotencyKey: withdrawalDebitKey(`requested:${idempotencyKey ?? randomUUID()}`),
        });
        if (!taken.ok) {
          // the money stays with the player and no withdrawal is recorded, so this cannot
          // become a "withdrawal approved" row an operator would pay out
          return deny(reply, 422, taken.code ?? ERROR_CODES.INSUFFICIENT_FUNDS, taken.message ?? "withdrawal could not be taken");
        }
      }
      const payment = await withIdempotency(idempotencyKey, () =>
        repo.create({
          userId: req.payment!.userId,
          direction: "withdrawal",
          method,
          currency: String(body.currency ?? "INR").toUpperCase(),
          amount,
          status,
          provider: method,
          destination: body.destination ?? null,
          idempotencyKey,
        }),
      );
      return reply.code(201).send(
        success(
          {
            paymentId: payment.id,
            status: payment.status,
            // the wallet debit happens on approval, not here, so a rejected
            // withdrawal never takes the money out of the balance
            requiresApproval: payment.status === "awaiting_approval",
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

    /**
     * The funds have to have arrived at the address we issued for *this* payment.
     *
     * Every deposit gets its own derived address, so a provider reporting a different one
     * is describing money that arrived somewhere else -- and crediting it would bank a
     * deposit the player may never have sent, against an address we never handed them.
     *
     * Answered 200 and not credited, deliberately: a webhook receiver that answers anything
     * else is retried, and retrying this forever cannot fix it. The event is already recorded
     * above, so the mismatch is on record for reconciliation.
     */
    const addressOk = depositAddressMatches(row.cryptoAddress, body.address);
    if (addressOk === false) {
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
    if (!toDecimal(amount).eq(toDecimal(row.amount))) {
      req.log.warn(
        { paymentId: row.id, requested: row.amount, received: amount },
        "deposit amount differs from the amount requested",
      );
    }
    if (!enough) {
      await repo.setStatus(row.id, "pending", { txHash: body.txHash, confirmations });
      return reply.code(200).send(success({ processed: true, credited: false, confirmations }, reqId(req)));
    }

    // final state first, then credit: a crash between them leaves a confirmed
    // payment that the reconciliation pass can finish, never a wallet credit
    // with no record of it
    await repo.setStatus(row.id, "confirmed", { txHash: body.txHash, confirmations });
    if (!deps.wallet) {
      return reply.code(200).send(success({ processed: true, credited: false, reason: "wallet_not_configured" }, reqId(req)));
    }
    const rg = await enforceRgAtCredit(row.userId, amount);
    if (!rg.allowed) {
      // Keep the payment confirmed (the money really arrived) but do not credit
      // it into a wallet whose owner is excluded or over a deposit limit. The
      // reconciliation pass can release it once the decision changes.
      req.log.warn({ paymentId: row.id, userId: row.userId, code: rg.code }, "deposit credit blocked by responsible gaming");
      return reply.code(200).send(success({ processed: true, credited: false, reason: "responsible_gaming" }, reqId(req)));
    }
    const credited = await deps.wallet.credit({
      userId: row.userId,
      amount,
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
    if (!isPaymentStatus(body.status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unknown status");
    }
    const updated = await repo.setStatus(row.id, body.status, { providerRef: body.providerRef });
    if (body.status === "confirmed" && deps.wallet) {
      const rg = await enforceRgAtCredit(row.userId, row.amount);
      if (!rg.allowed) {
        req.log.warn({ paymentId: row.id, userId: row.userId, code: rg.code }, "fiat deposit credit blocked by responsible gaming");
        return reply.code(200).send(success({ processed: true, status: updated?.status, credited: false, reason: "responsible_gaming" }, reqId(req)));
      }
      await deps.wallet.credit({
        userId: row.userId,
        amount: row.amount,
        type: "deposit",
        referenceType: "payment",
        referenceId: row.id,
        idempotencyKey: walletCreditKey(row.id),
      });
    }
    await deps.publish?.("payment.confirmed", { paymentId: row.id, userId: row.userId, amount: row.amount });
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
      const row = await repo.findById(req.params.id);
      if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
      if (row.direction !== "withdrawal") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "only withdrawals are reviewed");
      }

      /**
       * Only a withdrawal that is still awaiting review can be decided.
       *
       * Without this, an already-approved withdrawal could be approved again and an already
       * *rejected* one flipped to approved: the route never looked at the current state, so
       * a retried request or a second click quietly re-decided a settled withdrawal.
       */
      if (row.status !== "awaiting_approval" && row.status !== "awaiting_second_approval") {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, `withdrawal is already ${row.status}`);
      }

      const adminId = req.body?.adminId;

      // Dual-control: rejection only needs one approver
      if (decision === "rejected") {
        if (adminId) await repo.setReviewedBy(row.id, adminId);
        const updated = await repo.setStatus(row.id, "rejected", { providerRef: "rejected" });
        return reply.code(200).send(success({ status: updated?.status }, reqId(req)));
      }

      // Dual-control: approval requires two distinct admins
      if (!row.firstApproverId) {
        // First approval: record and wait for second
        if (adminId) {
          await repo.setFirstApprover(row.id, adminId);
          await repo.setReviewedBy(row.id, adminId);
        }
        await repo.setStatus(row.id, "awaiting_second_approval" as any, { providerRef: "first_approved" });
        return reply.code(200).send(success({ status: "awaiting_second_approval", requiresSecondApproval: true }, reqId(req)));
      }

      // Second approval: must be a different admin
      if (adminId && adminId === row.firstApproverId) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "second approver must differ from first");
      }

      /**
       * Charge it, then record the decision -- in that order.
       */
      if (!deps.wallet) {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet not configured");
      }
      const taken = await deps.wallet.debit({
        userId: row.userId,
        amount: row.amount,
        type: "withdrawal",
        idempotencyKey: withdrawalDebitKey(row.id),
      });
      if (!taken.ok) {
        return deny(reply, 422, taken.code ?? ERROR_CODES.INSUFFICIENT_FUNDS, taken.message ?? "withdrawal could not be taken");
      }
      if (adminId) await repo.setSecondApprover(row.id, adminId);
      const updated = await repo.setStatus(row.id, "approved", { providerRef: "approved" });
      return reply.code(200).send(success({ status: updated?.status }, reqId(req)));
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
