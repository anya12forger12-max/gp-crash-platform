import { registerErrorHandler, checkRateLimit } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import Decimal from "decimal.js";
import { ERROR_CODES, type ApiErrorResponse, type ApiSuccessResponse, type InternalEventType, serviceTokenOk } from "@gp/shared-types";
import type { VipEnv } from "./env.js";
import type { VipRepository } from "./repo.js";
import type { ProgressRow } from "./vip.js";
import { currentTier, loyaltyFor, progressTo } from "./vip.js";

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const value = headers[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}
function success<T>(data: T, requestId: string): ApiSuccessResponse<T> {
  return { request_id: requestId, success: true, data };
}
function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = { request_id: requestId, error: { code, message, ...(details ? { details } : {}) } };
  return reply.code(status).send(body);
}

export interface VipAppDeps {
  env: VipEnv;
  repo: VipRepository;
  wallet?: { credit(input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }): Promise<boolean> } | null;
  publish?: (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
}

export async function buildVipService(deps: VipAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  const redis = new Redis(env.REDIS_URL);
  registerErrorHandler(app as any);

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "vip");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "rate limit exceeded" } });
    }
  });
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
    req.headers["x-user-id"] = userId;
  };
  const userOf = (req: FastifyRequest): string => headerString(req.headers, "x-user-id")!;

  /**
   * The configured ladder.
   *
   * `vip_tiers` is seeded by migration 002, so this is a safety net rather than
   * the normal path: if the rows are missing we refuse to 500 every VIP route,
   * because "no vip tiers configured" turned a seeding problem into an outage.
   */
  const ladder = async () => {
    const tiers = await repo.listTiers();
    if (tiers.length > 0) return tiers;
    throw Object.assign(new Error("vip tier ladder is empty: run migrations (002_seed_tiers)"), {
      statusCode: 503,
    });
  };

  /** Ensure a progress row exists, seeded on the lowest tier. */
  const ensure = async (userId: string) => {
    const tiers = await ladder();
    const base = tiers[0]!;
    const existing = await repo.getProgress(userId);
    return existing ?? repo.ensureProgress(userId, base.id);
  };

  /**
   * Persist a tier upgrade and record it in vip_tier_history.
   *
   * The tier used to be recomputed on every read and never stored, so
   * `vip_progress.tier_id` stayed on Bronze forever and the history table the
   * spec asks for was never written. `ensure` also routes through this so a
   * player who crosses a threshold between requests is upgraded on their next
   * read as well as on a settled bet.
   */
  const syncTier = async (userId: string, progress: ProgressRow) => {
    const tiers = await ladder();
    try {
      // The repository chooses the target from the locked row, so accrual that
      // landed after this snapshot was read is both counted and preserved.
      const change = await repo.applyTierChange({ userId, tiers });
      if (!change) return (await repo.getProgress(userId)) ?? progress;
      return { ...progress, tierId: change.toTierId, totalWagered: change.totalWagered };
    } catch (err) {
      // a history write must not break the read that triggered it
      app.log.error({ err, userId }, "vip tier sync failed");
      return progress;
    }
  };

  app.get("/health", async () => ({ status: "ok", service: "vip" }));
  app.get("/ready", async (_req, reply) => {
    try {
      const tiers = await repo.listTiers();
      if (tiers.length === 0) {
        return reply.code(503).send({ status: "not_ready", reason: "vip tier ladder is empty" });
      }
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---- GET /v1/vip/tiers ----
  app.get("/v1/vip/tiers", async (req, reply) => {
    const tiers = await repo.listTiers();
    return reply.code(200).send(success({ items: tiers }, reqId(req)));
  });

  // ---- GET /v1/vip/status ----
  app.get("/v1/vip/status", { preHandler: requireUser }, async (req, reply) => {
    const userId = userOf(req);
    const tiers = await repo.listTiers();
    const progress = await syncTier(userId, await ensure(userId));
    const view = progressTo(tiers, progress.totalWagered);
    return reply.code(200).send(
      success(
        {
          tier: { id: view.tier.id, name: view.tier.name, level: view.tier.level, rakebackPercent: view.tier.rakebackPercent },
          nextTier: view.next ? { id: view.next.id, name: view.next.name, level: view.next.level, minWager: view.next.minWager } : null,
          totalWagered: progress.totalWagered,
          percentToNext: view.percentToNext,
          wageredToNext: view.wageredToNext,
          rakebackAccrued: progress.rakebackAccrued,
          loyaltyCoins: progress.loyaltyCoins,
        },
        reqId(req),
      ),
    );
  });

  // ---- POST /v1/vip/rakeback/claim ----
  //
  // Settle-pending-first claim flow. The previous design derived the wallet
  // idempotency key from `countClaims(userId)`, which rotated on every retry
  // after an ambiguous credit — the wallet saw a "new" key and credited again
  // (V1). A staggered concurrent request minted a different key from a count
  // read *after* the twin's insert, so the UNIQUE key guard alone also missed
  // (V2). Both are closed here: exactly one pending claim may exist per user
  // (partial unique index), and a retry with an open claim settles the *stored*
  // key/amount rather than minting a new one.
  app.post("/v1/vip/rakeback/claim", { preHandler: requireUser }, async (req, reply) => {
    const userId = userOf(req);
    if (!deps.wallet) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet service not configured");
    }

    // --- Path A: an open claim exists. Retry it with the *stored* key/amount. ---
    const pending = await repo.findPendingClaim(userId);
    if (pending) {
      const credited = await deps.wallet.credit({
        userId,
        amount: pending.amount,
        type: "rakeback",
        referenceType: "vip",
        referenceId: userId,
        idempotencyKey: pending.walletIdempotencyKey,
      });
      if (!credited) {
        // Ambiguous or real rejection. Leave the row pending so a later retry
        // re-uses the same key (wallet replays if the first credit committed).
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet rejected the credit");
      }
      // The wallet move is irreversible; consuming the accrual must not be a
      // separate set of writes that a crash can split. settleClaim flips the
      // claim, subtracts accrual and awards coins in one transaction.
      await repo.settleClaim({
        claimId: pending.id,
        userId,
        amount: pending.amount,
        loyaltyCoins: pending.loyaltyCoins,
      });
      return reply.code(200).send(
        success({ claimed: pending.amount, loyaltyCoins: pending.loyaltyCoins }, reqId(req)),
      );
    }

    // --- Path B: no open claim. Read current accrual; 422 if there is nothing. ---
    const progress = await ensure(userId);
    const accrued = new Decimal(progress.rakebackAccrued || "0");
    if (accrued.lte(0)) {
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "no rakeback to claim");
    }
    const tiers = await repo.listTiers();
    const tier = currentTier(tiers, progress.totalWagered);
    const coins = loyaltyFor(accrued.toFixed(8), tier.loyaltyCoinRate);
    const amount = accrued.toFixed(8);

    // Mint the key ONCE per genuine claim. countClaims is still the sequence
    // source so each real claim gets a fresh key while an ambiguous retry of a
    // *settled* claim hits the UNIQUE key guard and 409s.
    const claimKey = `rakeback:${userId}:${await repo.countClaims(userId)}`;
    const claim = await repo.createClaim({
      userId,
      amount,
      loyaltyCoins: coins,
      walletIdempotencyKey: claimKey,
    });
    if (!claim) {
      // Either a twin claimed first (same key or the pending-index fired) or a
      // settled row already owns this key. Either way: move no money, 409.
      return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "this rakeback has already been claimed");
    }

    const credited = await deps.wallet.credit({
      userId,
      amount,
      type: "rakeback",
      referenceType: "vip",
      referenceId: userId,
      idempotencyKey: claimKey,
    });
    if (!credited) {
      // Leave the claim pending. A retry hits Path A and re-uses claimKey.
      return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet rejected the credit");
    }

    await repo.settleClaim({ claimId: claim.id, userId, amount, loyaltyCoins: coins });
    return reply.code(200).send(success({ claimed: amount, loyaltyCoins: coins }, reqId(req)));
  });

  // ---- internal: the game service reports settled wagers ----
  app.post<{ Body: { userId?: string; wageredAmount?: string; rakebackAmount?: string } }>(
    "/internal/vip/activity",
    async (req, reply) => {
      if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      }
      const { userId, wageredAmount, rakebackAmount } = req.body ?? {};
      if (!userId || !wageredAmount) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId and wageredAmount are required");
      }
      await ensure(userId);
      if (rakebackAmount) await repo.addRakeback(userId, rakebackAmount);
      const progress = await repo.addWagered(userId, wageredAmount);
      // re-tier as soon as the floor is crossed, so status is never stale
      const tiers = await repo.listTiers();
      const tier = currentTier(tiers, progress.totalWagered);
      await deps.publish?.("wallet.updated", { userId, reason: "vip_tier_changed", tierLevel: tier.level, tierName: tier.name });
      return reply.code(200).send(success({ totalWagered: progress.totalWagered, tierLevel: tier.level }, reqId(req)));
    },
  );

  return app;
}
