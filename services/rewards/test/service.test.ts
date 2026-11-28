import { describe, it, expect, beforeEach, vi } from "vitest";
import type { EventBus } from "@gp/event-bus";

import {
  buildRewardsService,
  type BonusWallet,
  type ExclusionState,
  type PlayerStateLookup,
} from "../src/app.js";
import { rewardsEnvSchema } from "../src/env.js";
import type {
  BetMetricsEvent,
  RewardsRepository,
  RewardClaimRow,
} from "../src/repo.js";
import type { MilestoneMetric, PlayerProgress, RewardDefinition, RewardKind } from "../src/eligibility.js";

/**
 * The rewards service as a running service: routes, the claim path, and the
 * ordering of the protective gates.
 *
 * The policy in `eligibility.ts` was already unit tested, so these tests are
 * deliberately about the parts that were missing and untestable in isolation --
 * that a claim actually reaches the wallet, that a double tap pays once, and
 * that a self-excluded player is refused at the route rather than in a helper
 * somebody could forget to call.
 */

const USER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const OTHER = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";
const SERVICE = "rewards-test-service-token-1234";

/** An in-memory repository that enforces the same uniqueness the database does. */
class FakeRewardsRepository implements RewardsRepository {
  rewards: RewardDefinition[] = [];
  progress = new Map<string, PlayerProgress>();
  claims: RewardClaimRow[] = [];
  metrics: BetMetricsEvent[] = [];
  processedEvents = new Set<string>();

  async listActiveRewards() {
    return this.rewards.filter((r) => r.active);
  }
  async findReward(code: string) {
    return this.rewards.find((r) => r.code === code) ?? null;
  }
  async getProgress(userId: string): Promise<PlayerProgress> {
    return (
      this.progress.get(userId) ?? {
        userId,
        values: { bets_placed: "0", total_wagered: "0", distinct_games: "0", winning_bets: "0" },
        bestMultiplier: "0",
        bestStreak: 0,
      }
    );
  }
  async applyBetMetrics(event: BetMetricsEvent) {
    // mirrors the production transaction: one envelope id advances progress once
    if (event.eventId) {
      if (this.processedEvents.has(event.eventId)) return false;
      this.processedEvents.add(event.eventId);
    }
    this.metrics.push(event);
    const p = await this.getProgress(event.userId);
    p.values.bets_placed = String(Number(p.values.bets_placed) + 1);
    p.values.total_wagered = String(Number(p.values.total_wagered) + Number(event.amount));
    if (event.won) p.values.winning_bets = String(Number(p.values.winning_bets) + 1);
    if (event.bestMultiplier) {
      p.bestMultiplier = String(Math.max(Number(p.bestMultiplier), Number(event.bestMultiplier)));
    }
    this.progress.set(event.userId, p);
    return true;
  }
  async syncDistinctGames(userId: string, count: number) {
    const p = await this.getProgress(userId);
    p.values.distinct_games = String(Math.max(Number(p.values.distinct_games ?? "0"), count));
    this.progress.set(userId, p);
  }
  async incrementMetric(userId: string, metric: "deposit_count" | "referrals", by = 1) {
    const p = await this.getProgress(userId);
    p.values[metric] = String(Number(p.values[metric] ?? "0") + by);
    this.progress.set(userId, p);
  }
  async hasClaimed(userId: string, rewardCode: string, periodKey: string) {
    return this.claims.some(
      (c) => c.userId === userId && c.rewardCode === rewardCode && c.periodKey === periodKey,
    );
  }
  async insertClaim(input: {
    userId: string;
    rewardCode: string;
    periodKey: string;
    kind: RewardKind;
    amount: string;
    walletReference: string | null;
  }) {
    // the unique constraint is the real idempotency boundary, so the fake
    // reproduces it rather than trusting a pre-check
    if (await this.hasClaimed(input.userId, input.rewardCode, input.periodKey)) return false;
    this.claims.push({
      id: `claim-${this.claims.length + 1}`,
      ...input,
      createdAt: new Date().toISOString(),
    });
    return true;
  }
  async listClaims(userId: string, limit: number) {
    return this.claims.filter((c) => c.userId === userId).slice(0, limit);
  }
}

function reward(over: Partial<RewardDefinition> = {}): RewardDefinition {
  return {
    code: "test-reward",
    name: "Test",
    description: "",
    kind: "achievement",
    metric: "bets_placed" as MilestoneMetric,
    target: "1",
    repeatable: false,
    active: true,
    ...over,
  };
}

interface Harness {
  app: Awaited<ReturnType<typeof buildRewardsService>>;
  repo: FakeRewardsRepository;
  walletCalls: Array<{ userId: string; amount: string; rewardId: string; reason: string }>;
  published: Array<{ type: string; payload: Record<string, unknown> }>;
  setExcluded(v: boolean): void;
  setUnknown(v: boolean): void;
  setLoss(net: string, limit: string): void;
}

async function harness(
  envOverrides: Record<string, unknown> = {},
  deps: { wallet?: Partial<BonusWallet>; playerState?: Partial<PlayerStateLookup> } = {},
): Promise<Harness> {
  const repo = new FakeRewardsRepository();
  const walletCalls: Harness["walletCalls"] = [];
  const published: Harness["published"] = [];
  let excluded = false;
  // simulates the responsible-gaming service being unreachable
  let unreachable = false;
  // A player who has set no loss limit gets "0", which the policy reads as the
  // limit already being reached -- fail-closed, and deliberate. The default here
  // is therefore a player who HAS set a limit, which is what most tests want.
  let loss: { netLoss: string; lossLimit: string } | null = { netLoss: "0", lossLimit: "1000.00000000" };

  const bus = { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined } as unknown as EventBus;

  const app = await buildRewardsService({
    env: rewardsEnvSchema.parse({
      NODE_ENV: "test",
      PORT: "3013",
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      REDIS_URL: "redis://localhost:6379",
      SERVICE_TOKEN: SERVICE,
      LOG_LEVEL: "silent",
      ...envOverrides,
    }),
    repo,
    bus,
    publish: async (type, payload) => {
      published.push({ type, payload });
    },
    wallet: {
      async creditBonus(input) {
        walletCalls.push(input);
        return deps.wallet?.creditBonus ? deps.wallet.creditBonus(input) : { ok: true };
      },
    },
    playerState: {
      async exclusionState() {
        if (deps.playerState?.exclusionState) return deps.playerState.exclusionState(USER);
        if (unreachable) return "unknown" as const;
        return (excluded ? "excluded" : "not-excluded") as ExclusionState;
      },
      async lossWindow() {
        return deps.playerState?.lossWindow ? deps.playerState.lossWindow(USER) : loss;
      },
    },
  });

  return {
    app,
    repo,
    walletCalls,
    published,
    setExcluded: (v) => { excluded = v; },
    setUnknown: (v) => { unreachable = v; },
    setLoss: (netLoss, lossLimit) => { loss = { netLoss, lossLimit }; },
  };
}

/** a player who has actually reached a milestone, so the money gates are what is under test */
function reached(h: Harness, bets = 10) {
  h.repo.progress.set(USER, {
    userId: USER,
    values: { bets_placed: String(bets), total_wagered: "100.00000000" },
    bestMultiplier: "0",
    bestStreak: 0,
  });
}

const asUser = (userId = USER) => ({ "x-user-id": userId }) as Record<string, string>;
const asService = () => ({ "x-service-token": SERVICE }) as Record<string, string>;

describe("rewards service", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });


  it("answers its health check", async () => {
    const res = await h.app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe("rewards");
  });

  it("hides monetary rewards from the catalogue while the flag is off", async () => {
    h.repo.rewards = [
      reward({ code: "badge", kind: "achievement" }),
      reward({ code: "cash", kind: "monetary", amount: "10" }),
    ];
    const res = await h.app.inject({ method: "GET", url: "/v1/rewards" });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.monetaryEnabled).toBe(false);
    // a client must not render a claim affordance for something that will be
    // refused at the route
    expect(data.items.map((i: { code: string }) => i.code)).toEqual(["badge"]);
  });

  it("shows monetary rewards once the flag is explicitly enabled", async () => {
    h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({ method: "GET", url: "/v1/rewards" });
    expect(res.json().data.items).toHaveLength(1);
    expect(res.json().data.monetaryEnabled).toBe(true);
  });

  it("requires authentication to read progress or claim", async () => {
    expect((await h.app.inject({ method: "GET", url: "/v1/rewards/progress" })).statusCode).toBe(401);
    expect(
      (await h.app.inject({ method: "POST", url: "/v1/rewards/claim", payload: { rewardCode: "x" } })).statusCode,
    ).toBe(401);
  });

  it("claims a reached achievement without touching the wallet", async () => {
    h.repo.rewards = [reward({ code: "first-bet" })];
    h.repo.progress.set(USER, {
      userId: USER,
      values: { bets_placed: "1" },
      bestMultiplier: "0",
      bestStreak: 0,
    });
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "first-bet" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.claimed.code).toBe("first-bet");
    // an achievement costs the platform nothing, so it must not go near money
    expect(h.walletCalls).toHaveLength(0);
    expect(h.published.map((p) => p.type)).toContain("reward.claimed");
  });

  it("pays a monetary reward through the wallet exactly once", async () => {
    h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(200);
    expect(h.walletCalls).toHaveLength(1);
    expect(h.walletCalls[0]?.amount).toBe("10");
    // the journal reference must be derived, so a retried payment replays
    expect(h.walletCalls[0]?.rewardId).toBe(res.json().data?.reference);
  });

  it("does not pay twice when a claim is double tapped", async () => {
    h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const body = { rewardCode: "cash" };
    const first = await h.app.inject({ method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: body });
    const second = await h.app.inject({ method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: body });

    expect(first.statusCode).toBe(200);
    // the second request is refused, and crucially the wallet was not called again
    expect(second.statusCode).toBe(409);
    expect(h.walletCalls).toHaveLength(1);
  });

  it("refuses a claim from a self-excluded player without consulting the wallet", async () => {
    h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    h.setExcluded(true);
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(409);
    // exclusion is checked before anything else: a reward for a self-excluded
    // account is an incentive to keep playing
    expect(h.walletCalls).toHaveLength(0);
  });

  it("refuses a monetary claim while monetary rewards are disabled", async () => {
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "cash" },
    });
    // refused loudly rather than silently downgraded, so an operator finds out
    expect(res.statusCode).toBe(422);
    expect(res.json().error?.code).toBe("MONETARY_REWARDS_DISABLED");
    expect(h.walletCalls).toHaveLength(0);
  });

  it("refuses a monetary reward to a player whose loss limit is already spent", async () => {
    h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.setLoss("1000.00000000", "1000.00000000");
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error?.code).toBe("LOSS_LIMIT_REACHED");
    expect(h.walletCalls).toHaveLength(0);
  });

  it("refuses a monetary reward above the hard ceiling", async () => {
    h = await harness({
      MONETARY_REWARDS_ENABLED: true,
      WALLET_URL: "http://wallet:3000",
      MAX_MONETARY_REWARD: "25.00000000",
    });
    reached(h);
    h.repo.rewards = [reward({ code: "big", kind: "monetary", amount: "500" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "big" },
    });
    expect(res.statusCode).toBe(422);
    expect(h.walletCalls).toHaveLength(0);
  });

  it("refuses a monetary reward larger than the player's share of their loss limit", async () => {
    h = await harness({
      MONETARY_REWARDS_ENABLED: true,
      WALLET_URL: "http://wallet:3000",
      MAX_MONETARY_REWARD: "100000.00000000",
      MAX_REWARD_VS_LOSS_LIMIT: 0.1,
    });
    reached(h);
    // limit 1000, share 10% = 100; a 500 reward is over the share but well
    // under the ceiling, so the share gate is unambiguously what fires
    h.setLoss("0.00000000", "1000.00000000");
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "500" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(422);
    expect(h.walletCalls).toHaveLength(0);
  });

  it("does not record a claim when the wallet payment fails, so the player can retry", async () => {
    h = await harness(
      { MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" },
      { wallet: { creditBonus: async () => ({ ok: false, code: "SERVICE_UNAVAILABLE" }) } },
    );
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(502);
    // burning the claim on a failed payment would deny the player the reward
    expect(h.repo.claims).toHaveLength(0);
  });

  it("refuses an unknown reward with 404", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rewards/claim",
      headers: asUser(),
      payload: { rewardCode: "nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("requires a rewardCode", async () => {
    const res = await h.app.inject({ method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("tells a player which rewards they have reached and why the rest are locked", async () => {
    h.repo.rewards = [
      reward({ code: "first-bet", target: "1" }),
      reward({ code: "thousand-bets", target: "1000" }),
    ];
    h.repo.progress.set(USER, { userId: USER, values: { bets_placed: "3" }, bestMultiplier: "0", bestStreak: 0 });
    const res = await h.app.inject({ method: "GET", url: "/v1/rewards/progress", headers: asUser() });
    expect(res.statusCode).toBe(200);
    const byCode = Object.fromEntries(
      res.json().data.items.map((i: { reward: { code: string }; status: string; reason: string | null }) => [
        i.reward.code,
        i,
      ]),
    );
    expect(byCode["first-bet"].status).toBe("claimable");
    expect(byCode["thousand-bets"].status).toBe("locked");
    // the reason is shown so a locked tile is explicable rather than mysterious
    expect(byCode["thousand-bets"].reason).toBe("milestone not reached");
  });

  it("never returns another player's progress", async () => {
    h.repo.progress.set(USER, { userId: USER, values: { bets_placed: "99" }, bestMultiplier: "0", bestStreak: 0 });
    h.repo.rewards = [reward({ code: "first-bet" })];
    const mine = await h.app.inject({ method: "GET", url: "/v1/rewards/progress", headers: asUser() });
    const theirs = await h.app.inject({ method: "GET", url: "/v1/rewards/progress", headers: asUser(OTHER) });
    expect(mine.json().data.items[0].status).toBe("claimable");
    expect(theirs.json().data.items[0].status).toBe("locked");
  });

  it("keeps internal routes behind the service token", async () => {
    for (const url of ["/internal/rewards/sync-games", "/internal/rewards/metric"]) {
      const res = await h.app.inject({ method: "POST", url, payload: { userId: USER, distinctGames: 3, metric: "deposit_count" } });
      expect(res.statusCode, url).toBe(401);
      const ok = await h.app.inject({
        method: "POST",
        url,
        headers: asService(),
        payload: { userId: USER, distinctGames: 3, metric: "deposit_count" },
      });
      expect(ok.statusCode, url).toBe(200);
    }
  });

  it("rejects a metric that is not a real one", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/internal/rewards/metric",
      headers: asService(),
      payload: { userId: USER, metric: "bets_placed" },
    });
    // only deposit_count and referrals may be bumped by hand; the rest are
    // derived from settled bets and must not be settable
    expect(res.statusCode).toBe(400);
  });

  it("advances progress from a bet.settled event, so reaching a milestone needs no action", async () => {
    const applied: BetMetricsEvent[] = [];
    const bus = {
      publish: async () => undefined,
      close: async () => undefined,
      subscribe: vi.fn(async (handler: (e: { payload: Record<string, unknown> }) => Promise<void>) => {
        await handler({ payload: { userId: USER, game: "crash", amount: "10.00000000", payout: "0", won: false } });
        return async () => undefined;
      }),
    } as unknown as EventBus;

    const app = await buildRewardsService({
      env: rewardsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3013",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        REDIS_URL: "redis://localhost:6379", SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
      }),
      repo: { ...new FakeRewardsRepository(), applyBetMetrics: async (e: BetMetricsEvent) => { applied.push(e); return true; } } as unknown as RewardsRepository,
      bus,
    });
    expect(applied).toHaveLength(1);
    expect(applied[0]?.userId).toBe(USER);
    expect(applied[0]?.amount).toBe("10.00000000");
    void app;
  });

  it("skips redelivered bet.settled envelopes so progress is not inflated", async () => {
    type Handler = (e: { id: string; payload: Record<string, unknown> }) => Promise<void>;
    let handler: Handler | null = null;
    const bus = {
      publish: async () => undefined,
      close: async () => undefined,
      subscribe: vi.fn(async (h: Handler) => {
        handler = h;
        return async () => undefined;
      }),
    } as unknown as EventBus;
    const repo = new FakeRewardsRepository();

    await buildRewardsService({
      env: rewardsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3013",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        REDIS_URL: "redis://localhost:6379", SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
      }),
      repo,
      bus,
    });
    expect(handler).not.toBeNull();
    const envelope = {
      id: "01JREPLAYENVELOPE0000001",
      payload: { userId: USER, game: "crash", amount: "10.00000000", payout: "0", won: false },
    };
    await handler!(envelope);
    await handler!(envelope);
    expect(repo.metrics).toHaveLength(1);
    expect(repo.metrics[0]?.eventId).toBe(envelope.id);
    expect(repo.progress.get(USER)?.values.total_wagered).toBe("10");
  });
});

describe("a claim that depends on a protection check fails closed", () => {
  /**
   * The original lookup returned a boolean, so an unreachable responsible-gaming
   * service was indistinguishable from "not excluded" and a missing loss window
   * was indistinguishable from "no limit". Both readings grant money. The lookup
   * is now tri-state, and a monetary claim -- the only claim that can pay anyone
   * -- refuses when the answer is "unknown".
   */
  it("refuses a monetary claim when the exclusion state cannot be determined", async () => {
    const h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.setUnknown(true);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];

    const res = await h.app.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(503);
    expect(h.walletCalls).toHaveLength(0);
    expect(h.repo.claims).toHaveLength(0);
  });

  it("refuses a monetary claim when the loss window cannot be determined", async () => {
    const h = await harness({ MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000" });
    reached(h);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];
    // the service is reachable for exclusion but its limits endpoint is not
    const broken = await buildRewardsService({
      env: rewardsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3013",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        REDIS_URL: "redis://localhost:6379", SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
        MONETARY_REWARDS_ENABLED: true, WALLET_URL: "http://wallet:3000",
      }),
      repo: h.repo,
      bus: { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined } as never,
      wallet: { async creditBonus(i) { h.walletCalls.push(i); return { ok: true }; } },
      playerState: {
        async exclusionState() { return "not-excluded" as const; },
        async lossWindow() { return null; },
      },
    });

    const res = await broken.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: { rewardCode: "cash" },
    });
    expect(res.statusCode).toBe(503);
    expect(h.walletCalls).toHaveLength(0);
  });

  it("still pays a non-monetary reward when the protection state is unknown", async () => {
    // the trade-off stated explicitly: a badge costs nothing, and refusing it
    // because a dependency was down would be a worse product for no safety gain
    const h = await harness();
    reached(h);
    h.setUnknown(true);
    h.repo.rewards = [reward({ code: "badge" })];

    const res = await h.app.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: { rewardCode: "badge" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("does not apply the fail-closed rule while monetary rewards are switched off", async () => {
    // the rule is scoped to money on purpose, so enabling it is the moment the
    // strictness switches with it
    const h = await harness({ MONETARY_REWARDS_ENABLED: false });
    reached(h);
    h.setUnknown(true);
    h.repo.rewards = [reward({ code: "cash", kind: "monetary", amount: "10" })];

    const res = await h.app.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asUser(), payload: { rewardCode: "cash" },
    });
    // refused anyway, but by the "not enabled" gate rather than by availability
    expect(res.statusCode).toBe(422);
    expect(res.json().error?.code).toBe("MONETARY_REWARDS_DISABLED");
  });
});
