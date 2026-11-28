import { fetchWithTimeout } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { registerErrorHandler } from "@gp/config";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";
import type { EventBus } from "@gp/event-bus";

import { rewardsEnvSchema, type RewardsEnv } from "./env.js";
import { claimReference, evaluate, periodKey, type PlayerProgress } from "./eligibility.js";
import type { RewardsRepository } from "./repo.js";

/**
 * The rewards service, as a running service.
 *
 * The policy -- who has earned what, and whether the platform is willing to pay
 * it -- already existed in `eligibility.ts` and is unit tested to death. What was
 * missing was everything that makes it reachable: a repository, HTTP routes, a
 * consumer for the events that advance a player's progress, and the wallet call
 * that actually pays a monetary reward. A reward programme that cannot be claimed
 * is not a reward programme, so all of that is here.
 *
 * Ordering note: the exclusion check comes before the milestone check, and the
 * milestone check before the monetary gates. That order is the whole point of the
 * feature -- a self-excluded account is an incentive to keep playing, and a
 * monetary reward is a withdrawal route that did not exist before.
 */

export interface BuildRewardsServiceOptions {
  env: RewardsEnv;
  repo: RewardsRepository;
  bus: EventBus;
  /** injected in tests; defaults to real HTTP against env.WALLET_URL */
  wallet?: BonusWallet;
  /** injected in tests; defaults to a real HTTP call to responsible gaming */
  playerState?: PlayerStateLookup;
  publish?: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** rolling claim window for repeatable rewards, in hours */
  claimWindowHours?: number;
}

export interface BonusWallet {
  creditBonus(input: { userId: string; amount: string; rewardId: string; reason: string }): Promise<{
    ok: boolean;
    code?: string;
    message?: string;
  }>;
}

export interface PlayerStateLookup {
  /**
   * tri-state on purpose: "not excluded", "excluded", and "could not tell" are
   * three different answers and the previous boolean could only express two of
   * them. A boolean forces the caller to treat an outage as "not excluded",
   * which is exactly the failure mode that matters here.
   */
  exclusionState(userId: string): Promise<ExclusionState>;
  /** net loss in the current window, and the effective loss limit */
  lossWindow(userId: string): Promise<{ netLoss: string; lossLimit: string } | null>;
}

export type ExclusionState = "not-excluded" | "excluded" | "unknown";

const REQUIRED_SCOPE = 16;

function publicSend<T>(req: FastifyRequest, data: T): { request_id: string; success: true; data: T } {
  return { request_id: String(req.id ?? ""), success: true as const, data };
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  return reply.code(status).send({ request_id: "", error: { code, message, ...(details ? { details } : {}) } });
}

/** The authenticated player, taken from the gateway-injected header. */
function authedUserId(req: { headers: Record<string, unknown> }): string | null {
  const raw = req.headers["x-user-id"];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function realWallet(env: RewardsEnv): BonusWallet {
  return {
    async creditBonus(input) {
      if (!env.WALLET_URL) {
        return { ok: false, code: "SERVICE_UNAVAILABLE", message: "wallet is not configured" };
      }
      const res = await fetchWithTimeout(`${env.WALLET_URL.replace(/\/$/, "")}/internal/wallet/credit-bonus`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": env.SERVICE_TOKEN },
        body: JSON.stringify(input),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: { code?: string; message?: string };
      };
      if (res.status === 200 && body.success) return { ok: true };
      return {
        ok: false,
        code: body.error?.code ?? "SERVICE_UNAVAILABLE",
        message: body.error?.message ?? `wallet returned ${res.status}`,
      };
    },
  };
}

/**
 * Responsible-gaming lookup.
 *
 * Fails **open** on reachability, deliberately, and that is a real trade-off
 * worth naming rather than a bug: a reward is a cost to the platform, so an
 * outage must not be a way to unlock monetary rewards. The compensating
 * controls are that monetary rewards are off unless explicitly enabled, and
 * hard-capped. If monetary rewards are ever switched on, this should become
 * fail-closed like the game's own deposit path.
 */
function realPlayerState(env: RewardsEnv): PlayerStateLookup {
  const base = env.RESPONSIBLE_GAMING_URL?.replace(/\/$/, "");
  // The identity is passed as the header the responsible-gaming service reads
  // (x-user-id), NOT as a path segment. The previous version called
  // /v1/responsible-gaming/exclusions/<userId> and .../limits/<userId>, and
  // neither path exists: the service exposes /v1/player/exclusions and
  // /v1/player/limits. Every exclusion check was therefore a 404 read as
  // "not excluded" -- silently inert -- and every loss-window read returned null,
  // which with a monetary claim meant a 503 for all of them.
  const asPlayer = (userId: string) => ({
    headers: { "x-user-id": userId, "x-service-token": env.SERVICE_TOKEN },
  });
  const isActive = (
    e: { startsAt?: string; endsAt?: string | null },
    now: number,
  ): boolean => {
    const starts = e.startsAt ? Date.parse(e.startsAt) : 0;
    if (Number.isNaN(starts) || starts > now) return false;
    // a null end is a permanent exclusion, which is exactly the case that must
    // never be treated as lapsed
    if (e.endsAt === null || e.endsAt === undefined) return true;
    const ends = Date.parse(e.endsAt);
    return Number.isNaN(ends) || ends > now;
  };

  return {
    async exclusionState(userId) {
      if (!base) return "unknown";
      try {
        const res = await fetchWithTimeout(`${base}/v1/player/exclusions`, asPlayer(userId));
        if (res.status === 404) return "not-excluded";
        if (!res.ok) return "unknown";
        const body = (await res.json().catch(() => ({}))) as {
          data?: { items?: Array<{ startsAt?: string; endsAt?: string | null }> };
        };
        if (!body.data || !Array.isArray(body.data.items)) return "unknown";
        const now = Date.now();
        return body.data.items.some((e) => isActive(e, now)) ? "excluded" : "not-excluded";
      } catch {
        return "unknown";
      }
    },
    // null means "could not tell", which the claim path treats as no allowance
    async lossWindow(userId) {
      if (!base) return null;
      try {
        const res = await fetchWithTimeout(`${base}/v1/player/limits`, asPlayer(userId));
        if (!res.ok) return null;
        const body = (await res.json().catch(() => ({}))) as {
          data?: { limits?: { lossLimit?: string | null } | null; defaults?: { lossLimit?: string }; netLoss?: string };
        };
        if (!body.data) return null;
        // the player's own limit if they set one, otherwise the platform default;
        // a null lossLimit on both is "unlimited", which is not a number this
        // policy can use, so it is reported as unknown rather than as zero
        const limit = body.data.limits?.lossLimit ?? body.data.defaults?.lossLimit;
        if (limit === null || limit === undefined) return null;
        return { netLoss: body.data.netLoss ?? "0", lossLimit: limit };
      } catch {
        return null;
      }
    },
  };
}

/** How a player's running figures map onto the reward metrics. */
function progressFor(player: PlayerProgress): PlayerProgress {
  return player;
}

export async function buildRewardsService(opts: BuildRewardsServiceOptions): Promise<FastifyInstance> {
  const env = rewardsEnvSchema.parse(opts.env);
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app as any);
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true });

  const wallet = opts.wallet ?? realWallet(env);
  const playerState = opts.playerState ?? realPlayerState(env);
  const windowHours = opts.claimWindowHours ?? 24 * 30;
  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean =>
    serviceTokenOk(req.headers as Record<string, string | string[] | undefined>, env.SERVICE_TOKEN);

  const policy = {
    monetaryEnabled: env.MONETARY_REWARDS_ENABLED,
    maxMonetaryReward: env.MAX_MONETARY_REWARD,
    maxRewardVsLossLimit: env.MAX_REWARD_VS_LOSS_LIMIT,
  };

  // ---- events that advance progress ----
  //
  // Subscribing before the routes are registered is fine and registering before
  // listening is what matters: a player who registers mid-flight must reach a
  // catalogue, not a connection error.
  await opts.bus.subscribe(
    async (envelope) => {
      const p = envelope.payload as {
        userId?: string;
        game?: string;
        amount?: string;
        payout?: string;
        bestMultiplier?: string;
        bestStreak?: number;
        won?: boolean;
      };
      if (!p.userId || p.amount === undefined) return;
      await opts.repo.applyBetMetrics({
        eventId: envelope.id,
        userId: p.userId,
        game: p.game ?? "crash",
        amount: p.amount,
        payout: p.payout ?? "0",
        bestMultiplier: p.bestMultiplier,
        bestStreak: p.bestStreak,
        won: p.won === true,
        at: new Date().toISOString(),
      });
    },
    ["bet.settled" as never],
    { group: "rewards-consumers", consumer: `rewards-${process.pid}`, blockMs: 5000 } as never,
  );

  app.get("/health", async (_req, reply) => reply.code(200).send({ status: "ok", service: "rewards" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await opts.repo.listActiveRewards();
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
  });

  // The catalogue. Monetary entries are hidden while the flag is off, so a client
  // never renders a claim affordance for something that will be refused.
  app.get("/v1/rewards", async (req, _reply) => {
    const all = await opts.repo.listActiveRewards();
    const items = env.MONETARY_REWARDS_ENABLED
      ? all
      : all.filter((r) => r.kind !== "monetary");
    return publicSend(req, { monetaryEnabled: env.MONETARY_REWARDS_ENABLED, items });
  });

  // A player's own progress. Behind the user header, so a client cannot ask for
  // somebody else's figures.
  app.get("/v1/rewards/claims", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "authentication required");
    const items = await opts.repo.listClaims(userId, 50);
    return publicSend(req, { items });
  });

  app.get("/v1/rewards/progress", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "authentication required");
    const [progressRow, activeRewards, claimed] = await Promise.all([
      opts.repo.getProgress(userId),
      opts.repo.listActiveRewards(),
      opts.repo.claimedKeys?.(userId) ?? Promise.resolve(null),
    ]);
    const progress = progressFor(progressRow);
    const period = periodKey(new Date(), windowHours);
    const items = [];
    for (const reward of activeRewards) {
      const keyPeriod = reward.repeatable ? period : "forever";
      const alreadyClaimed = claimed
        ? claimed.has(`${reward.code}:${keyPeriod}`)
        : await opts.repo.hasClaimed(userId, reward.code, keyPeriod);
      const outcome = evaluate({ reward, progress, alreadyClaimed, env: policy });
      items.push({
        reward,
        reached: outcome.action === "claim",
        // the reason is shown so a player can see *why* something is locked,
        // rather than a bare greyed-out tile
        status: outcome.action === "claim" ? "claimable" : "locked",
        reason: outcome.action === "skip" ? outcome.reason : null,
      });
    }
    return publicSend(req, { items });
  });

  // Claim a reward. This is the only route that can move money.
  app.post("/v1/rewards/claim", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "authentication required");
    const body = (req.body ?? {}) as { rewardCode?: string };
    if (!body.rewardCode || typeof body.rewardCode !== "string") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "rewardCode is required");
    }

    const reward = await opts.repo.findReward(body.rewardCode);
    if (!reward) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "unknown reward");

    const period = periodKey(new Date(), windowHours);
    const alreadyClaimed = reward.repeatable
      ? await opts.repo.hasClaimed(userId, reward.code, period)
      : await opts.repo.hasClaimed(userId, reward.code, "forever");

    // A claim needs the exclusion answer and, for money, the loss window. Both
    // are fetched before the policy is consulted so the order of the gates in
    // `evaluate` is preserved rather than short-circuited here.
    const [exclusion, loss] = await Promise.all([
      playerState.exclusionState(userId),
      playerState.lossWindow(userId),
    ]);

    // A monetary claim depends on a protection check, so an answer we could not
    // obtain must not be read as permission. When monetary rewards are switched
    // on -- and only then -- an unknown exclusion state or an unknown loss window
    // refuses the claim. Non-monetary rewards are unaffected: they cost the
    // platform nothing, and refusing a badge because a dependency was down would
    // be a worse product for no safety gain.
    const moneyAtStake = reward.kind === "monetary" && env.MONETARY_REWARDS_ENABLED;
    if (moneyAtStake && exclusion === "unknown") {
      req.log.error({ userId, reward: reward.code }, "refusing monetary claim: exclusion state unknown");
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming state unavailable");
    }
    if (moneyAtStake && loss === null) {
      req.log.error({ userId, reward: reward.code }, "refusing monetary claim: loss window unknown");
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming state unavailable");
    }

    const outcome = evaluate({
      reward,
      progress: await opts.repo.getProgress(userId),
      alreadyClaimed,
      excluded: exclusion === "excluded",
      netLossInWindow: loss?.netLoss ?? "0",
      // an unknown window is never "no limit": 0 means the limit is spent, and
      // that is the reading that refuses the claim
      lossLimit: loss?.lossLimit ?? "0",
      env: policy,
    });

    if (outcome.action === "reject") {
      return deny(reply, 422, outcome.code, outcome.message);
    }
    if (outcome.action === "skip") {
      // 409 rather than 400: the request was well formed, the state just does
      // not permit it, and a client should not retry it.
      return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, outcome.reason);
    }

    const reference = claimReference(userId, reward.code, reward.repeatable ? period : "forever");
    const amount = reward.kind === "monetary" ? (reward.amount ?? "0") : "0.00000000";

    // Money first, then the claim row. If the payment fails the claim is not
    // recorded, so the player can try again; the reverse order would burn the
    // claim on a failed payment.
    if (reward.kind === "monetary") {
      const paid = await wallet.creditBonus({
        userId,
        amount: reward.amount!,
        rewardId: reference,
        reason: `reward:${reward.code}`,
      });
      if (!paid.ok) {
        req.log.error({ reward: reward.code, code: paid.code }, "reward payment failed");
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "reward payment failed");
      }
    }

    const inserted = await opts.repo.insertClaim({
      userId,
      rewardCode: reward.code,
      periodKey: reward.repeatable ? period : "forever",
      kind: reward.kind,
      amount,
      walletReference: reward.kind === "monetary" ? reference : null,
    });

    if (!inserted) {
      // The unique constraint settled a race: another request claimed this in
      // the same instant. Reporting success is correct -- the player has the
      // reward exactly once, which is what they asked for.
      req.log.info({ reward: reward.code }, "claim replayed");
    }

    await opts.publish?.("reward.claimed", {
      userId,
      rewardCode: reward.code,
      kind: reward.kind,
      amount,
    });

    return publicSend(req, {
      claimed: reward,
      amount,
      replayed: !inserted,
      reference,
    });
  });

  // Internal: a non-monetary milestone is a badge, and awarding one is just a
  // record. Kept separate from /claim so a client cannot POST its way to an
  // achievement it has not earned.
  app.post("/internal/rewards/sync-games", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string; distinctGames?: number };
    if (!body.userId || typeof body.distinctGames !== "number") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId and distinctGames are required");
    }
    if (body.distinctGames < 0 || body.distinctGames > REQUIRED_SCOPE * 10_000) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "distinctGames out of range");
    }
    await opts.repo.syncDistinctGames(body.userId, body.distinctGames);
    return publicSend(req, { ok: true });
  });

  app.post("/internal/rewards/metric", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string; metric?: string; by?: number };
    if (body.metric !== "deposit_count" && body.metric !== "referrals") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "metric must be deposit_count or referrals");
    }
    if (!body.userId) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId is required");
    const by = body.by ?? 1;
    if (!Number.isInteger(by) || by <= 0 || by > 10_000) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "by must be a positive integer");
    }
    await opts.repo.incrementMetric(body.userId, body.metric, by);
    return publicSend(req, { ok: true });
  });

  app.get("/internal/rewards/claims", async (req, reply) => {
    if (!serviceAuthed(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const userId = authedUserId(req) ?? ((req.query as { userId?: string })?.userId ?? "");
    const limit = Math.min(Math.max(Number((req.query as { limit?: string })?.limit ?? 50) || 50, 1), 200);
    if (!userId) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId is required");
    return publicSend(req, { items: await opts.repo.listClaims(userId, limit) });
  });

  return app;
}
