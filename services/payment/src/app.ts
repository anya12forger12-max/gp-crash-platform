import { registerErrorHandler, checkRateLimit, checkResponsibleGaming } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { Readable } from "node:stream";
import { ERROR_CODES, idSchema, type ApiErrorResponse, type ApiSuccessResponse, type InternalEventType, checkMoney, describeMoneyProblem, serviceTokenOk, toDecimal } from "@gp/shared-types";
import type { PaymentEnv } from "./env.js";
import { confirmationRequirements } from "./env.js";
import type { PaymentRepository, PaymentRow, WithdrawalRiskStats } from "./repo.js";
import {
  canonicalNetwork,
  deriveDepositAddress,
  isFullyConfirmed,
  isPaymentStatus,
  type PaymentStatus,
  normaliseAmount,
  resolveNetwork,
  verifyWebhookSignature,
  walletCreditKey,
  withdrawalStatus,
  withdrawalDebitKey,
  depositAddressMatches,
  isAutoApproved,
  resolveCurrency,
  resolveFiatProvider,
  withdrawalPayoutKey,
  withdrawalReversalKey,
} from "./payment.js";
import { scoreWithdrawal } from "./risk.js";
import { idempotencyFingerprint, idempotencyMatches, type IdempotencyPayload } from "./idempotency.js";
import { attemptReversal, queueReversal } from "./reversal.js";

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

/**
 * Money crosses service boundaries as a decimal string. Validate at the edge,
 * then normalise: `normaliseAmount` alone truncates a 9th decimal and accepts
 * exponent notation, which would silently change the value being moved.
 */
function ingressAmount(value: unknown): { ok: true; amount: string } | { ok: false; message: string } {
  const checked = checkMoney(value);
  if (!checked.ok) return { ok: false, message: describeMoneyProblem(checked.problem) };
  return { ok: true, amount: normaliseAmount(String(value)) };
}

function conflictDeny(reply: FastifyReply): FastifyReply {
  return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "Idempotency-Key was used with a different payload");
}

/** A fiat callback can only describe a deposit's settlement, not a review stage. */
const DEPOSIT_WEBHOOK_STATUSES: PaymentStatus[] = ["pending", "confirmed", "completed", "failed", "rejected"];

/**
 * A redelivery of an event that already confirmed the deposit is not a stale
 * event: the first delivery may have confirmed the row before the wallet credit
 * failed. It may finish the credit, but only if it describes exactly the same
 * settlement as the row already stores. Without this, `advanceDeposit` refuses
 * to touch a confirmed row and the redelivery is discarded as stale, losing the
 * deposit forever.
 */
function isRetryOfConfirmedDeposit(
  row: PaymentRow | null,
  input: { amount: string; txHash?: string; providerRef?: string; confirmations?: number },
): row is PaymentRow {
  if (!row || (row.status !== "confirmed" && row.status !== "completed")) return false;
  if (!toDecimal(row.amount).eq(toDecimal(input.amount))) return false;
  if (input.txHash && row.txHash !== input.txHash) return false;
  if (input.providerRef && row.providerRef !== input.providerRef) return false;
  if (input.confirmations !== undefined && row.confirmations > input.confirmations) return false;
  return true;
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
  /**
   * Provider payout adapter (the spec's `sendPayout`). Called with a stable
   * idempotency key so a retry after a partial failure cannot pay twice.
   * Without it a withdrawal is refused rather than marked approved and never paid.
   */
  payout?: {
    send(input: {
      paymentId: string;
      idempotencyKey: string;
      userId: string;
      method: "crypto" | "fiat";
      currency: string;
      amount: string;
      destination: Record<string, unknown> | null;
    }): Promise<{ ok: boolean; providerRef?: string; code?: string; message?: string }>;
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
    // No checker configured in a local/dev deployment: keep the demo path
    // rather than refusing every deposit. Any real deployment must name the RG
    // service (the env schema enforces this) and an unconfigured checker always
    // fails closed, so a missing URL can never silently mint balance.
    if (!deps.responsibleGaming && !env.RESPONSIBLE_GAMING_URL) {
      const production = env.NODE_ENV === "production" || env.NODE_ENV === "staging";
      return production
        ? { allowed: false, code: "RG_UNAVAILABLE", message: "responsible gaming enforcement is not configured" }
        : { allowed: true };
    }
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

  /**
   * Persist reversal work before attempting it, and keep the payment in the
   * retryable `pending` state until Wallet confirms the credit. Previously the
   * refund was a log-only best effort and the row went straight to `failed` --
   * a wallet outage permanently took the player's money. The outbox row is
   * keyed by the persisted payment id, so every retry replays the same Wallet
   * idempotency key.
   */
  const recordFailedPayout = async (row: PaymentRow, reason: string, req: FastifyRequest): Promise<void> => {
    const wallet = deps.wallet;
    const job = await queueReversal(repo, {
      paymentId: row.id,
      userId: row.userId,
      amount: row.amount,
      idempotencyKey: withdrawalReversalKey(row.id),
    });
    if (job.status === "done") return;
    const current = await repo.findById(row.id);
    if (current?.status !== "failed" && current?.status !== "completed") {
      await repo.setStatus(row.id, "pending", { providerRef: reason });
    }
    if (!wallet) {
      req.log.error({ paymentId: row.id }, "wallet not configured; reversal queued for retry");
      return;
    }
    const confirmed = await attemptReversal(repo, wallet, job);
    if (!confirmed) req.log.warn({ paymentId: row.id }, "reversal unconfirmed; durable outbox will retry");
  };

  /**
   * Debit, pay out via the provider, and only then mark the withdrawal completed.
   *
   * The withdrawal row is persisted before this helper runs, so every money
   * leg is keyed by the committed payment id. A provider failure does not
   * terminalise the row: it becomes reversal work that is retried until Wallet
   * confirms the refund.
   */
  const fulfilWithdrawal = async (
    row: PaymentRow,
    req: FastifyRequest,
  ): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> => {
    const wallet = deps.wallet;
    if (!wallet || !deps.payout) {
      req.log.error({ paymentId: row.id }, "payout or wallet not configured for withdrawal");
      return { ok: false, status: 503, code: ERROR_CODES.SERVICE_UNAVAILABLE, message: "payout rail unavailable" };
    }
    const taken = await wallet.debit({
      userId: row.userId,
      amount: row.amount,
      type: "withdrawal",
      idempotencyKey: withdrawalDebitKey(row.id),
    });
    if (!taken.ok) {
      // No money moved, so unlike a failed reversal this may be terminalised
      // immediately. The row exists because it is written before the debit.
      await repo.setStatus(row.id, "failed", { providerRef: taken.code ?? "withdrawal_debit_failed" });
      return { ok: false, status: 422, code: taken.code ?? ERROR_CODES.INSUFFICIENT_FUNDS, message: taken.message ?? "withdrawal could not be taken" };
    }
    const result = await deps.payout.send({
      paymentId: row.id,
      idempotencyKey: withdrawalPayoutKey(row.id),
      userId: row.userId,
      method: row.method,
      currency: row.currency,
      amount: row.amount,
      destination: row.destination,
    });
    if (!result.ok) {
      await recordFailedPayout(row, result.code ?? "payout_failed", req);
      return { ok: false, status: 502, code: ERROR_CODES.SERVICE_UNAVAILABLE, message: result.message ?? "provider payout failed" };
    }
    await repo.setStatus(row.id, "completed", { providerRef: result.providerRef ?? withdrawalPayoutKey(row.id) });
    return { ok: true };
  };

  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "payment");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "rate limit exceeded");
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

  /**
   * Replay-safe: the same key returns the original payment *only* when the
   * request payload is unchanged. `null` means conflict; callers deny 409 before
   * doing any downstream money work.
   */
  const withIdempotency = async (
    key: string | null,
    expected: IdempotencyPayload,
    build: () => Promise<PaymentRow>,
  ): Promise<PaymentRow | null> => {
    if (!key) return build();
    const existing = await repo.findByIdempotencyKey(key);
    if (existing) return idempotencyMatches(existing, expected) ? existing : null;
    const created = await build();
    // A concurrent request may have won the unique-key race with a different
    // payload. Its row is the one committed, so compare that, not our input.
    return idempotencyMatches(created, expected) ? created : null;
  };

  /**
   * Serialise lookup + allocate + create per idempotency key inside this
   * instance. Two same-key clicks must not each derive an address before either
   * sees the existing payment. Across instances the unique index on
   * `idempotency_key` is still the final guard; `repo.create` returns the
   * committed row to the loser, and the caller returns THAT row's address.
   */
  const keyLocks = new Map<string, Promise<void>>();
  const withIdempotencyLock = async <T>(key: string | null, work: () => Promise<T>): Promise<T> => {
    if (!key) return work();
    const previous = keyLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    keyLocks.set(key, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (keyLocks.get(key) === tail) keyLocks.delete(key);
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
      const { key: idempotencyKey, invalidHeader } = resolveIdempotencyKey(req, body.idempotencyKey);
      if (invalidHeader) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "Idempotency-Key header must be a UUID");
      }
      const resolved = resolveNetwork(String(body.coin ?? ""), String(body.network ?? ""));
      if (!resolved) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported coin or network");
      }
      const userId = req.payment!.userId;
      const expected: IdempotencyPayload = {
        userId,
        direction: "deposit",
        method: "crypto",
        currency: resolved.coin,
        amount: "0", // the real amount arrives with the confirmed tx
        provider: "crypto",
      };
      const payment = await withIdempotencyLock(idempotencyKey, async (): Promise<PaymentRow | null> => {
        // Look before allocating: a retry that lost the first response must be
        // told to fund the address attached to the original payment, not a fresh
        // one the webhook would later reject as an address mismatch.
        const existing = idempotencyKey ? await repo.findByIdempotencyKey(idempotencyKey) : null;
        if (existing) {
          return idempotencyMatches(existing, expected) ? existing : null;
        }

        // One locked step: reserve the index, derive the address from it, and
        // store it. Splitting these is the race that handed two concurrent
        // deposits the same address.
        const { address } = await repo.allocateAddress(
          { userId, ...resolved },
          (index) => deriveDepositAddress(userId, resolved.coin, resolved.network, index, seed),
        );
        return repo.create({
          ...expected,
          status: "pending",
          provider: "crypto",
          cryptoAddress: address,
          idempotencyKey,
          idempotencyFingerprint: idempotencyFingerprint(expected),
        });
      });
      if (!payment) return conflictDeny(reply);

      // Always report the address the payment actually persisted. A concurrent
      // same-key loser may have derived a different one before the unique index
      // handed it the winner's row; returning its local address would recreate
      // the replay bug without the HTTP race.
      const address = payment.cryptoAddress;
      if (!address) {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "deposit address unavailable");
      }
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
      const parsed = ingressAmount(body.amount);
      if (!parsed.ok) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, parsed.message);
      const amount = parsed.amount;
      const provider = resolveFiatProvider(body.provider ?? "p2p");
      if (!provider) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported fiat provider");
      }
      const currency = resolveCurrency(body.currency ?? "INR", "fiat");
      if (!currency) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported fiat currency");
      }
      const expected: IdempotencyPayload = {
        userId: req.payment!.userId,
        direction: "deposit",
        method: "fiat",
        currency,
        amount,
        provider,
      };
      const payment = await withIdempotency(idempotencyKey, expected, () =>
        repo.create({
          ...expected,
          status: "pending",
          idempotencyKey,
          idempotencyFingerprint: idempotencyFingerprint(expected),
        }),
      );
      if (!payment) return conflictDeny(reply);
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
      const parsed = ingressAmount(body.amount);
      if (!parsed.ok) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, parsed.message);
      const amount = parsed.amount;
      if (!body.destination || typeof body.destination !== "object") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "destination is required");
      }
      const method = body.method === "fiat" ? "fiat" : "crypto";
      const currency = resolveCurrency(body.currency ?? (method === "fiat" ? "INR" : "USDT"), method);
      if (!currency) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unsupported currency for withdrawal method");
      }
      const expected: IdempotencyPayload = {
        userId: req.payment!.userId,
        direction: "withdrawal",
        method,
        currency,
        amount,
        provider: method,
        destination: body.destination as Record<string, unknown>,
      };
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
          if (!idempotencyMatches(existing, expected)) return conflictDeny(reply);
          let status = existing.status;
          // A crash after the row was written but before the provider call left
          // an `approved` withdrawal: resume it with the same stable keys.
          if (existing.direction === "withdrawal" && existing.status === "approved") {
            const resumed = await fulfilWithdrawal(existing, req);
            if (!resumed.ok) return deny(reply, resumed.status, resumed.code, resumed.message);
            status = (await repo.findById(existing.id))?.status ?? "completed";
          }
          return reply.code(201).send(
            success(
              {
                paymentId: existing.id,
                status,
                requiresApproval: status === "awaiting_approval" || status === "awaiting_second_approval",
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
          repo.getWithdrawalRiskStats(req.payment!.userId, currency),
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
       * Auto-approved means no human will ever look at this withdrawal again, so
       * it has to be debited *and* handed to the payout provider in this request.
       * The old code stopped at a debited `approved` row: no provider call, no
       * money sent, no reconciliation item. Fail closed when no payout rail exists.
       */
      if (isAutoApproved(status) && !deps.payout) {
        req.log.error("payout rail not configured for auto-approved withdrawal");
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payout rail unavailable");
      }
      const paymentId = randomUUID();
      /**
       * Row first, money second. The old path debited under a local random id
       * and only then inserted the payment; a DB failure or crash in between
       * stranded the debit with no row to reverse against. Now the committed
       * payment id owns every wallet/provider idempotency key.
       */
      let payment: PaymentRow;
      try {
        payment = await repo.create({
          id: paymentId,
          ...expected,
          status,
          idempotencyKey,
          idempotencyFingerprint: idempotencyFingerprint(expected),
        });
      } catch {
        // Nothing has been debited yet, so there is no provisional money to
        // release and no durable work to record. A retry starts cleanly.
        throw new Error("withdrawal could not be persisted before any money moved");
      }
      // The unique index returns the committed row to a concurrent same-key
      // loser. Compare THAT row's fingerprint before replaying it, so a racing
      // request with a different payload cannot inherit this response.
      if (!idempotencyMatches(payment, expected)) return conflictDeny(reply);
      if (payment.id !== paymentId) {
        // A concurrent same-key request won the unique-index race. Its row is
        // the one that owns the money legs; never debit under our unpersisted
        // local id. The winner (or its replay) completes the payment.
        return reply.code(201).send(
          success(
            {
              paymentId: payment.id,
              status: payment.status,
              requiresApproval: payment.status === "awaiting_approval" || payment.status === "awaiting_second_approval",
            },
            reqId(req),
          ),
        );
      }
      let finalStatus = payment.status;
      if (isAutoApproved(payment.status)) {
        const fulfilled = await fulfilWithdrawal(payment, req);
        if (!fulfilled.ok) {
          return deny(reply, fulfilled.status, fulfilled.code, fulfilled.message);
        }
        finalStatus = (await repo.findById(payment.id))?.status ?? "completed";
      }
      return reply.code(201).send(
        success(
          {
            paymentId: payment.id,
            status: finalStatus,
            // a held withdrawal is charged by the review route, not here
            requiresApproval: finalStatus === "awaiting_approval" || finalStatus === "awaiting_second_approval",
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
      providerRef?: string;
      currency?: string;
      amount?: string;
      confirmations?: number;
      network?: string;
    };
    if (!body.eventId) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "eventId is required");
    }
    // Only a *processed* event is a replay. A recorded event whose wallet leg
    // failed stays retryable so the provider's redelivery can finish the credit.
    const fresh = await repo.recordWebhook({
      provider: "crypto",
      eventId: body.eventId,
      payload: body as Record<string, unknown>,
    });
    if (!fresh) {
      return reply.code(200).send(success({ processed: false, reason: "duplicate_event" }, reqId(req)));
    }
    const consume = () => repo.markWebhookProcessed(body.eventId!);
    const ignored = (reason: string) => consume().then(() =>
      reply.code(200).send(success({ processed: false, credited: false, reason }, reqId(req))));

    const row = body.paymentId ? await repo.findById(body.paymentId) : null;
    if (!row || row.direction !== "deposit" || row.method !== "crypto") {
      // A signed callback naming a withdrawal (or a fiat payment) must never
      // become a deposit credit. Stop retrying; the signature proves it is a
      // provider event that needs reconciliation, not a transient failure.
      return ignored("wrong_payment");
    }

    if (body.currency && body.currency.trim().toUpperCase() !== row.currency) {
      return ignored("currency_mismatch");
    }
    const parsedAmount = ingressAmount(body.amount);
    if (!parsedAmount.ok) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `provider-confirmed ${parsedAmount.message}`);
    }
    const amount = parsedAmount.amount;
    if (!Number.isInteger(body.confirmations) || (body.confirmations as number) < 0) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "confirmations must be a non-negative integer");
    }
    const confirmations = body.confirmations as number;
    // The network comes from the provider, but the *required depth* is our own
    // configured value for that chain. An unknown alias must not fall through to
    // the permissive 3-block default, and a network this coin does not use is a
    // malformed event rather than a 3-confirmation shortcut.
    const network = canonicalNetwork(String(body.network ?? ""));
    if (!resolveNetwork(row.currency, network)) return ignored("network_mismatch");

    // event_id is not the only identity a provider uses. A redelivery with a
    // fresh event id but the same tx hash or provider reference still describes
    // one payment and must not credit it again.
    if (body.txHash) {
      const duplicate = await repo.findByTxHash(body.txHash);
      if (duplicate && duplicate.id !== row.id) return ignored("duplicate_transaction");
      if (row.txHash && row.txHash !== body.txHash) return ignored("transaction_mismatch");
    }
    if (body.providerRef) {
      const duplicate = await repo.findByProviderRef(body.providerRef);
      if (duplicate && duplicate.id !== row.id) return ignored("duplicate_provider_ref");
      if (row.providerRef && row.providerRef !== body.providerRef) return ignored("provider_ref_mismatch");
    }

    /**
     * The funds have to have arrived at the address we issued for *this* payment.
     * Every deposit gets its own derived address, so a provider reporting a different one
     * is describing money that arrived somewhere else.
     */
    if (depositAddressMatches(row.cryptoAddress, body.address) === false) {
      req.log.error(
        { paymentId: row.id, issued: row.cryptoAddress, reported: body.address },
        "deposit address does not match the address issued for this payment",
      );
      return ignored("address_mismatch");
    }

    // Store the provider's figure, not the client's requested amount. A mismatch
    // is logged for reconciliation, but the money that actually arrived is what
    // gets credited -- absorbing an overpayment silently is worse.
    if (!toDecimal(amount).eq(toDecimal(row.amount))) {
      req.log.warn(
        { paymentId: row.id, requested: row.amount, received: amount },
        "deposit amount differs from the amount requested",
      );
    }
    // advanceDeposit refuses a stale event and keeps confirmations monotone, so
    // a delayed low-confirmation callback cannot drag `confirmed` back to `pending`.
    const updated = await repo.advanceDeposit(row.id, {
      status: isFullyConfirmed(confirmations, network, required) ? "confirmed" : "pending",
      amount,
      txHash: body.txHash,
      confirmations,
      providerRef: body.providerRef,
    });
    let settled = updated;
    if (!settled) {
      // The row may already be confirmed by this same event from an earlier
      // delivery whose wallet credit failed. Finish that credit instead of
      // throwing the redelivery away as stale.
      const current = await repo.findById(row.id);
      if (!isRetryOfConfirmedDeposit(current, { amount, txHash: body.txHash, providerRef: body.providerRef, confirmations })) {
        return ignored("stale_event");
      }
      settled = current;
    }
    const enough = isFullyConfirmed(settled.confirmations, network, required);
    if (!enough) {
      await consume();
      return reply.code(200).send(success({ processed: true, credited: false, confirmations }, reqId(req)));
    }

    // A credit that failed (or an RG block) leaves the event unconsumed so the
    // provider's retry can finish it. The wallet credit is keyed by payment id,
    // so a repeated attempt can never double-credit.
    if (!deps.wallet) {
      return reply.code(200).send(success({ processed: true, credited: false, reason: "wallet_not_configured" }, reqId(req)));
    }
    const rg = await enforceRgAtCredit(row.userId, amount);
    if (!rg.allowed) {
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
    if (credited) await consume();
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
    const body = req.body as {
      eventId?: string;
      paymentId?: string;
      status?: string;
      providerRef?: string;
      currency?: string;
      amount?: string;
    };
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
    const consume = () => repo.markWebhookProcessed(body.eventId!);
    const ignored = (reason: string) => consume().then(() =>
      reply.code(200).send(success({ processed: false, credited: false, reason }, reqId(req))));

    const row = body.paymentId ? await repo.findById(body.paymentId) : null;
    if (!row || row.direction !== "deposit" || row.method !== "fiat") {
      // A provider callback naming a withdrawal must never be treated as a
      // deposit: that was the cheapest way to mint wallet balance.
      return ignored("wrong_payment");
    }
    // A provider callback moves a deposit, never a withdrawal into an approval
    // stage it has no business entering.
    if (!isPaymentStatus(body.status) || !DEPOSIT_WEBHOOK_STATUSES.includes(body.status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unknown status");
    }
    if (body.currency && body.currency.trim().toUpperCase() !== row.currency) {
      return ignored("currency_mismatch");
    }
    // The client chose `amount` at checkout; the provider's callback is the only
    // trustworthy figure at credit time. Missing or malformed means no credit.
    const parsedAmount = ingressAmount(body.amount);
    if (!parsedAmount.ok) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `provider-confirmed ${parsedAmount.message}`);
    }
    const amount = parsedAmount.amount;
    if (body.providerRef) {
      const duplicate = await repo.findByProviderRef(body.providerRef);
      if (duplicate && duplicate.id !== row.id) return ignored("duplicate_provider_ref");
      if (row.providerRef && row.providerRef !== body.providerRef) return ignored("provider_ref_mismatch");
    }

    const updated = await repo.advanceDeposit(row.id, {
      status: body.status,
      amount,
      providerRef: body.providerRef,
    });
    let settled = updated;
    if (!settled) {
      const current = await repo.findById(row.id);
      if (!isRetryOfConfirmedDeposit(current, { amount, providerRef: body.providerRef })) return ignored("stale_event");
      settled = current;
    }
    const confirmed = settled.status === "confirmed" || settled.status === "completed";
    if (!confirmed) {
      await consume();
      return reply.code(200).send(success({ processed: true, status: settled.status, credited: false }, reqId(req)));
    }
    if (!deps.wallet) {
      return reply.code(200).send(success({ processed: true, status: settled.status, credited: false, reason: "wallet_not_configured" }, reqId(req)));
    }
    const rg = await enforceRgAtCredit(row.userId, amount);
    if (!rg.allowed) {
      req.log.warn({ paymentId: row.id, userId: row.userId, code: rg.code }, "fiat deposit credit blocked by responsible gaming");
      return reply.code(200).send(success({ processed: true, status: settled.status, credited: false, reason: "responsible_gaming" }, reqId(req)));
    }
    const credited = await deps.wallet.credit({
      userId: row.userId,
      amount,
      type: "deposit",
      referenceType: "payment",
      referenceId: row.id,
      idempotencyKey: walletCreditKey(row.id),
    });
    if (credited) {
      await consume();
      await deps.publish?.("payment.confirmed", { paymentId: row.id, userId: row.userId, amount });
    }
    return reply.code(200).send(success({ processed: true, status: settled.status, credited }, reqId(req)));
  });

  // ---- internal, called by the admin risk service ----
  app.get("/internal/payments", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const query = req.query as { status?: string; limit?: string };
    const requested = query.status ?? "pending";
    const statuses: PaymentStatus[] =
      requested === "pending"
        ? ["awaiting_approval", "awaiting_second_approval"]
        : isPaymentStatus(requested) && (requested === "awaiting_approval" || requested === "awaiting_second_approval")
          ? [requested]
          : [];
    if (statuses.length === 0) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be a withdrawal review status");
    }
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50) || 50));
    const rows = await repo.listByStatuses(statuses, limit);
    return reply.code(200).send(success({ items: rows.map(publicPayment) }, reqId(req)));
  });

  app.get<{ Params: { id: string } }>("/internal/payments/:id", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const row = await repo.findById(req.params.id).catch(() => null);
    if (!row || row.direction !== "withdrawal") return deny(reply, 404, ERROR_CODES.NOT_FOUND, "withdrawal not found");
    return reply.code(200).send(success({ withdrawal: publicPayment(row) }, reqId(req)));
  });

  /**
   * 02_API.md names the peer routes `/approve` and `/reject`; both share the
   * same state machine here. `approved` is an in-flight payout, not a settled
   * state: a retry resumes it with the same wallet/payout idempotency keys
   * instead of leaving money debited but never sent after a crash.
   */
  const reviewWithdrawal = async (
    id: string,
    decision: "approved" | "rejected",
    adminId: string | undefined,
    req: FastifyRequest,
    reply: FastifyReply,
  ) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    if (!adminId?.trim()) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "adminId is required for a withdrawal decision");
    }
    const operator = adminId.trim();
    const row = await repo.findById(id);
    if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "payment not found");
    if (row.direction !== "withdrawal") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "only withdrawals are reviewed");
    }

    const resumable = decision === "approved" && row.status === "approved" && Boolean(row.secondApproverId);
    if (
      row.status !== "awaiting_approval" &&
      row.status !== "awaiting_second_approval" &&
      !resumable
    ) {
      return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, `withdrawal is already ${row.status}`);
    }

    // Rejection only needs one admin, but the state guard must be atomic: the
    // row read above may already have moved on to a second approval or payout.
    if (decision === "rejected") {
      const updated = await repo.rejectWithdrawal(row.id, row.status, operator);
      if (!updated) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "withdrawal is no longer awaiting this review stage");
      }
      return reply.code(200).send(success({ status: updated.status }, reqId(req)));
    }

    // First approval: claim the row atomically so two concurrent requests
    // cannot both start the second-approval stage.
    if (row.status === "awaiting_approval") {
      const claimed = await repo.claimWithdrawalReview(
        row.id, "awaiting_approval", "awaiting_second_approval", operator, "first",
      );
      if (!claimed) return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "withdrawal is already being reviewed");
      return reply.code(200).send(success({ status: claimed.status, requiresSecondApproval: true }, reqId(req)));
    }

    // Second approval: a different admin must claim the final stage.
    if (row.status === "awaiting_second_approval") {
      if (!row.firstApproverId) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "withdrawal has no first approver");
      }
      if (operator === row.firstApproverId) {
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "second approver must differ from first");
      }
      const claimed = await repo.claimWithdrawalReview(
        row.id, "awaiting_second_approval", "approved", operator, "second",
      );
      if (!claimed) return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "withdrawal is already being paid out");
      return finishPayout(claimed, row.id, req, reply);
    }

    // Crash recovery: dual control already passed, so only the money leg is
    // retried. Both provider calls use keys derived from the payment id.
    return finishPayout(row, row.id, req, reply);
  };

  const finishPayout = async (
    row: PaymentRow,
    claimId: string,
    req: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const fulfilled = await fulfilWithdrawal(row, req);
    // Nothing moved on 422 (debit refused) or 503 (rail not configured), so
    // the claim must go back to the review queue. 502 is different: the debit
    // happened and was reversed, and the row is terminal `failed`.
    if (!fulfilled.ok && (fulfilled.status === 422 || fulfilled.status === 503)) {
      await repo.releaseWithdrawalClaim(claimId, "awaiting_second_approval", "second");
    }
    if (!fulfilled.ok) {
      return deny(reply, fulfilled.status, fulfilled.code, fulfilled.message);
    }
    const final = await repo.findById(claimId);
    return reply.code(200).send(success({ status: final?.status ?? "completed" }, reqId(req)));
  };

  app.post<{ Params: { id: string }; Body: { adminId?: string } }>(
    "/internal/payments/:id/approve",
    async (req, reply) => reviewWithdrawal(req.params.id, "approved", req.body?.adminId, req, reply),
  );

  app.post<{ Params: { id: string }; Body: { adminId?: string } }>(
    "/internal/payments/:id/reject",
    async (req, reply) => reviewWithdrawal(req.params.id, "rejected", req.body?.adminId, req, reply),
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
  if (!env.PAYOUT_API_URL) {
    problems.push(
      "PAYOUT_API_URL is not set — withdrawals cannot reach a provider and would be " +
        "left approved but unpaid.",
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
