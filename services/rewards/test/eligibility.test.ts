import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";

import {
  evaluate,
  claimReference,
  periodKey,
  type RewardDefinition,
  type PlayerProgress,
  type EvaluateInput,
} from "../src/eligibility.js";
import { rewardsEnvSchema, type RewardsEnv } from "../src/env.js";

/**
 * Reward eligibility.
 *
 * The tests that matter most are the negative ones: a reward programme that
 * cannot be abused by a misconfigured catalogue or by a player who has hit a
 * limit is the whole difference between a milestone system and a money printer.
 */

const env = rewardsEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  MAX_MONETARY_REWARD: "50",
  MAX_REWARD_VS_LOSS_LIMIT: "0.1",
  MONETARY_REWARDS_ENABLED: true,
  LOG_LEVEL: "silent",
});

const progress: PlayerProgress = {
  userId: "u1",
  values: { bets_placed: "100", total_wagered: "5000", distinct_games: "3", winning_bets: "20" },
  bestMultiplier: "9.50",
  bestStreak: 4,
};

const reward = (over: Partial<RewardDefinition> = {}): RewardDefinition => ({
  code: "first-100-bets",
  name: "Century",
  description: "place 100 bets",
  kind: "achievement",
  metric: "bets_placed",
  target: "100",
  repeatable: false,
  active: true,
  ...over,
});

function input(over: Partial<EvaluateInput> = {}): EvaluateInput {
  return {
    reward: reward(),
    progress,
    alreadyClaimed: false,
    env: {
      monetaryEnabled: env.MONETARY_REWARDS_ENABLED,
      maxMonetaryReward: env.MAX_MONETARY_REWARD,
      maxRewardVsLossLimit: env.MAX_REWARD_VS_LOSS_LIMIT,
    },
    ...over,
  };
}

describe("non-monetary rewards", () => {
  it("claims when the milestone is reached", () => {
    expect(evaluate(input()).action).toBe("claim");
  });

  it("skips when the milestone is not reached", () => {
    const r = evaluate(input({ reward: reward({ target: "101" }) }));
    expect(r).toMatchObject({ action: "skip" });
  });

  it("skips a repeat claim of a one-time reward", () => {
    expect(evaluate(input({ alreadyClaimed: true }))).toMatchObject({ action: "skip" });
  });

  it("allows a repeatable reward again", () => {
    const r = evaluate(input({ reward: reward({ repeatable: true }), alreadyClaimed: true }));
    expect(r.action).toBe("claim");
  });

  it("skips an inactive reward", () => {
    expect(evaluate(input({ reward: reward({ active: false }) }))).toMatchObject({ action: "skip" });
  });

  it("reads the best multiplier from its own field, not the metric map", () => {
    const r = evaluate(input({ reward: reward({ metric: "best_multiplier", target: "9" }) }));
    expect(r.action).toBe("claim");
  });

  it("counts distinct games from the metric map", () => {
    const r = evaluate(input({ reward: reward({ metric: "distinct_games", target: "3" }) }));
    expect(r.action).toBe("claim");
  });
});

describe("exclusion always wins", () => {
  // the ordering that matters: an excluded player is skipped before the
  // milestone is even considered, so a reward can never be an incentive to
  // keep playing for someone who asked to stop
  it("skips a milestone that WAS reached", () => {
    const r = evaluate(input({ excluded: true }));
    expect(r).toMatchObject({ action: "skip" });
  });

  it("skips a monetary reward that WAS reached", () => {
    const r = evaluate(
      input({ excluded: true, reward: reward({ kind: "monetary", amount: "10" }) }),
    );
    expect(r).toMatchObject({ action: "skip" });
  });
});

describe("monetary rewards", () => {
  const money = (over: Partial<RewardDefinition> = {}) =>
    reward({ kind: "monetary", amount: "10", metric: "bets_placed", target: "100", ...over });

  it("claims a monetary reward within policy", () => {
    expect(evaluate(input({ reward: money() })).action).toBe("claim");
  });

  it("is refused outright when monetary rewards are switched off", () => {
    // refused, not silently downgraded: an operator must learn that a catalogue
    // entry is not being paid
    const r = evaluate(input({ reward: money(), env: { monetaryEnabled: false, maxMonetaryReward: "50", maxRewardVsLossLimit: 0.1 } }));
    expect(r).toMatchObject({ action: "reject", code: "MONETARY_REWARDS_DISABLED" });
  });

  it("refuses a catalogue amount above the hard ceiling", () => {
    // otherwise the catalogue, not the deployment, decides the liability
    const r = evaluate(input({ reward: money({ amount: "500" }) }));
    expect(r).toMatchObject({ action: "reject", code: "REWARD_EXCEEDS_CEILING" });
  });

  it("refuses a reward above the configured share of the loss limit", () => {
    // loss limit 200 -> 10% is 20, so 25 must be refused
    const r = evaluate(input({ reward: money({ amount: "25" }), lossLimit: "200", netLossInWindow: "0" }));
    expect(r).toMatchObject({ action: "reject", code: "REWARD_EXCEEDS_LOSS_LIMIT_SHARE" });
  });

  it("refuses any monetary reward once the loss limit is reached", () => {
    // a reward must not be a reason to keep playing past a cap
    const r = evaluate(input({ reward: money({ amount: "5" }), lossLimit: "200", netLossInWindow: "200" }));
    expect(r).toMatchObject({ action: "reject", code: "LOSS_LIMIT_REACHED" });
  });

  it("refuses a reward that only just fits when the player is near the cap", () => {
    const r = evaluate(input({ reward: money({ amount: "10" }), lossLimit: "200", netLossInWindow: "195" }));
    // 10% of 200 is 20, so the share test passes, but only 5 of allowance is left
    // before the cap bites -- a reward must not walk the player past it
    expect(r).toMatchObject({ action: "reject", code: "REWARD_EXCEEDS_REMAINING_LOSS_HEADROOM" });
  });

  it("rejects a malformed amount in the catalogue", () => {
    for (const bad of ["-5", "0", "abc", "Infinity", ""]) {
      const r = evaluate(input({ reward: money({ amount: bad }) }));
      expect(r, bad).toMatchObject({ action: "reject" });
    }
  });

  it("rejects a number where a decimal string is required", () => {
    const r = evaluate(input({ reward: money({ amount: 10 as unknown as string }) }));
    expect(r).toMatchObject({ action: "reject", code: "INVALID_REWARD_AMOUNT" });
  });

  it("allows a reward when the limit figures are unavailable", () => {
    // the responsible-gaming service being unreachable must not silently block
    // every reward; the gateway already fails closed on the money path itself
    const r = evaluate(input({ reward: money() }));
    expect(r.action).toBe("claim");
  });
});

describe("claim references", () => {
  const now = new Date("2026-09-20T12:00:00.000Z");

  it("does not collide for two ids that collided under the old 32-bit digest", () => {
    // These two real uuids both hashed to "claim-na78uf-1h" for ten-bets/forever.
    // Under the old digest the second player was refused by the wallet on every retry,
    // permanently, and one player's second reward was silently paid nothing.
    expect(claimReference("c3819e02-70f8-4497-89f8-49538cabf662", "ten-bets", "forever")).not.toBe(
      claimReference("ff3ef80e-7161-4542-af35-f295769633f8", "ten-bets", "forever"),
    );
  });

  it("is stable for the same player, reward and period", () => {
    const a = claimReference("u1", "first-100-bets", "p1");
    const b = claimReference("u1", "first-100-bets", "p1");
    expect(a).toBe(b);
  });

  it("differs per player, so one player cannot replay another's claim", () => {
    expect(claimReference("u1", "r", "p1")).not.toBe(claimReference("u2", "r", "p1"));
  });

  it("differs per reward", () => {
    expect(claimReference("u1", "a", "p1")).not.toBe(claimReference("u1", "b", "p1"));
  });

  it("differs per period, so a repeatable reward pays once per window", () => {
    expect(claimReference("u1", "r", "p1")).not.toBe(claimReference("u1", "r", "p2"));
  });

  it("produces a non-crypto but well-distributed key", () => {
    const keys = new Set(Array.from({ length: 2000 }, (_, i) => claimReference(`u${i}`, "r", "p1")));
    expect(keys.size).toBe(2000);
  });

  it("buckets periods on a UTC window", () => {
    const a = periodKey(new Date("2026-09-20T00:00:00Z"), 24);
    const b = periodKey(new Date("2026-09-20T23:59:59Z"), 24);
    const c = periodKey(new Date("2026-09-21T00:00:01Z"), 24);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
});

describe("uuid safety", () => {
  it("the reward catalogue is keyed by code, not a raw uuid, so a claim reference stays a string", () => {
    expect(typeof claimReference(randomUUID(), "r", "p1")).toBe("string");
  });
});
