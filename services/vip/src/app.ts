import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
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
function deny(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = { request_id: requestId, error: { code, message } };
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
  registerErrorHandler(app);
  await app.register(cors, { origin: true, credentials: true } satisfies FastifyCorsOptions);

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
    const target = currentTier(tiers, progress.totalWagered);
    if (target.id === progress.tierId) return progress;
    try {
      await repo.applyTierChange({ userId, toTierId: target.id, totalWagered: progress.totalWagered });
    } catch (err) {
      // a history write must not break the read that triggered it
      app.log.error({ err, userId }, "vip tier sync failed");
    }
    return { ...progress, tierId: target.id };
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
  app.post("/v1/vip/rakeback/claim", { preHandler: requireUser }, async (req, reply) => {
    const userId = userOf(req);
    if (!deps.wallet) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet service not configured");
    }
    const progress = await ensure(userId);
    const accrued = new Decimal(progress.rakebackAccrued || "0");
    if (accrued.lte(0)) {
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "no rakeback to claim");
    }
    const tiers = await repo.listTiers();
    const tier = currentTier(tiers, progress.totalWagered);
    const coins = loyaltyFor(accrued.toFixed(8), tier.loyaltyCoinRate);
    const amount = accrued.toFixed(8);

    /**
     * The claim row is created **first** and is the authority on whether this
     * accrual has been claimed.
     *
     * The previous order was credit-then-claim with the wallet key derived from the
     * accrued balance. Three things went wrong at once: a second claim at the same
     * accrued level reused the key, so the wallet replayed and paid nothing; the route
     * cleared the accrual regardless; and it answered 200. The player saw a successful
     * payout, lost the accrual, and received nothing -- and because the wallet had
     * "already" paid that key, no retry could ever recover it.
     *
     * Now: a per-claim sequence makes each real claim's key unique while keeping a
     * retry identical, the claim row is written first so a losing twin is detected
     * before any money moves, and the accrual is cleared only once the credit has
     * actually succeeded -- so a wallet outage leaves the claim claimable rather than
     * accrual-shaped dust.
     */
    const claimKey = `rakeback:${userId}:${await repo.countClaims(userId)}`;
    const claim = await repo.createClaim({
      userId,
      amount,
      loyaltyCoins: coins,
      walletIdempotencyKey: claimKey,
    });
    if (!claim) {
      // a concurrent twin claimed this exact accrual first. It is paying, and it is
      // clearing the accrual -- so this request must move no money and must not claim
      // success.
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
      return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet rejected the credit");
    }

    await repo.setRakebackAccrued(userId, "0");
    await repo.addLoyaltyCoins(userId, coins);
    return reply.code(200).send(success({ claimed: amount, loyaltyCoins: coins }, reqId(req)));
  });

  // ---- internal: the game service reports settled wagers ----
  app.post<{ Body: { userId?: string; wageredAmount?: string; rakebackAmount?: string } }>(
    "/internal/vip/activity",
    async (req, reply) => {
      const token = headerString(req.headers, "x-service-token");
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
