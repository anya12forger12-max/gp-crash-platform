import { checkMoney, stableRef, toDecimal } from "@gp/shared-types";

/**
 * Reward eligibility, as pure functions.
 *
 * The rule that shapes everything here: a reward is something a player receives
 * for having done something, and the cost of it falls on the house. That makes
 * every reward a liability, and it makes an unbounded one a way to create money.
 * So the checks below are ordered cheapest-and-most-absolute first, and the
 * monetary path is gated behind a feature flag that defaults off.
 *
 * Non-monetary rewards (badges, streaks, counters) are the default because they
 * satisfy "incentivise players to reach milestones" at no cost and with no
 * withdrawal route.
 */

export type RewardKind = "achievement" | "streak" | "monetary";

export type MilestoneMetric =
  | "bets_placed"
  | "total_wagered"
  | "distinct_games"
  | "winning_bets"
  | "best_multiplier"
  | "deposit_count"
  | "referrals";

export interface RewardDefinition {
  code: string;
  name: string;
  description: string;
  kind: RewardKind;
  metric: MilestoneMetric;
  /** the threshold the player must reach */
  target: string;
  /** only for kind = "monetary" */
  amount?: string;
  /** a reward a player may claim once per rolling period, for repeating milestones */
  repeatable: boolean;
  active: boolean;
}

export interface PlayerProgress {
  userId: string;
  /** per-metric running totals, keyed by MilestoneMetric */
  values: Record<string, string>;
  bestMultiplier: string;
  bestStreak: number;
}

export type ClaimOutcome =
  | { action: "claim"; reward: RewardDefinition }
  | { action: "skip"; reason: string }
  | { action: "reject"; code: string; message: string };

export interface EvaluateInput {
  reward: RewardDefinition;
  progress: PlayerProgress;
  /** whether the player has already claimed this non-repeatable reward */
  alreadyClaimed: boolean;
  /** set from the responsible-gaming service, when reachable */
  excluded?: boolean;
  /** the player's current loss figure within the loss-limit window */
  netLossInWindow?: string;
  /** the player's effective loss limit */
  lossLimit?: string;
  env: {
    monetaryEnabled: boolean;
    maxMonetaryReward: string;
    maxRewardVsLossLimit: number;
  };
}

function metricValue(progress: PlayerProgress, metric: MilestoneMetric): number {
  if (metric === "best_multiplier") return Number(progress.bestMultiplier);
  if (metric === "distinct_games") return Number(progress.values.distinct_games ?? "0");
  return Number(progress.values[metric] ?? "0");
}

export function evaluate(input: EvaluateInput): ClaimOutcome {
  const { reward, progress } = input;

  // 1. an excluded player gets nothing, not even a badge. A reward for a
  //    self-excluded account is an incentive to keep playing.
  if (input.excluded) {
    return { action: "skip", reason: "account is excluded" };
  }
  if (!reward.active) return { action: "skip", reason: "reward is not active" };
  if (reward.repeatable === false && input.alreadyClaimed) {
    return { action: "skip", reason: "already claimed" };
  }

  // 2. the milestone itself
  if (metricValue(progress, reward.metric) < Number(reward.target)) {
    return { action: "skip", reason: "milestone not reached" };
  }

  // 3. only then the monetary gates
  if (reward.kind !== "monetary") return { action: "claim", reward };

  if (!input.env.monetaryEnabled) {
    // refused, not silently downgraded: an operator must know a catalogue entry
    // is not being paid rather than discovering it in a reconciliation
    return {
      action: "reject",
      code: "MONETARY_REWARDS_DISABLED",
      message: "monetary rewards are not enabled on this deployment",
    };
  }

  const amount = checkMoney(reward.amount ?? "");
  if (!amount.ok) {
    return { action: "reject", code: "INVALID_REWARD_AMOUNT", message: "reward amount is not a valid money string" };
  }

  const cap = checkMoney(input.env.maxMonetaryReward);
  if (cap.ok && amount.value!.gt(cap.value!)) {
    // a catalogue value above the hard ceiling is a configuration error, and
    // allowing it would mean the catalogue decides the liability
    return {
      action: "reject",
      code: "REWARD_EXCEEDS_CEILING",
      message: `reward exceeds the per-reward ceiling of ${input.env.maxMonetaryReward}`,
    };
  }

  // A reward must not become a way to keep playing past a loss cap, so a reward
  // is bounded by the loss limit it is helping the player to ignore.
  // A loss of ZERO is legitimate and is the common case. It has to be parsed with
  // allowZero, or the whole block below is skipped for exactly the players it was
  // written to protect -- someone who has not lost anything yet, and who is
  // therefore still free to take the reward and keep playing.
  const lossLimit = checkMoney(input.lossLimit ?? "", { allowZero: true });
  const netLoss = checkMoney(input.netLossInWindow ?? "0", { allowZero: true });
  if (lossLimit.ok && netLoss.ok) {
    const remaining = toDecimal(lossLimit.value!).minus(toDecimal(netLoss.value!));
    if (remaining.lte(0)) {
      return {
        action: "reject",
        code: "LOSS_LIMIT_REACHED",
        message: "loss limit reached; no monetary reward is issued",
      };
    }
    const share = toDecimal(lossLimit.value!).times(input.env.maxRewardVsLossLimit);
    if (amount.value!.gt(share)) {
      return {
        action: "reject",
        code: "REWARD_EXCEEDS_LOSS_LIMIT_SHARE",
        message: `reward exceeds ${(input.env.maxRewardVsLossLimit * 100).toFixed(0)}% of the loss limit`,
      };
    }
    // and it must fit in what is LEFT before the cap bites, not merely clear the
    // share test: a player 5 short of their limit should not receive a 10 reward
    // that walks them straight past it
    if (amount.value!.gt(remaining)) {
      return {
        action: "reject",
        code: "REWARD_EXCEEDS_REMAINING_LOSS_HEADROOM",
        message: "reward exceeds the remaining allowance before the loss limit",
      };
    }
  }

  return { action: "claim", reward };
}

/**
 * The claim's journal reference. Derived from the player and the reward so a
 * retry replays rather than pays twice, and so a repeatable reward is
 * distinguishable per period.
 */
export function claimReference(userId: string, rewardCode: string, periodKey: string): string {
  /**
   * This is a *money* dedupe key, not a security boundary -- but it still has to be
   * collision-free, which is a different requirement and the old version missed it.
   *
   * It was a 32-bit `h * 31 + charCode` digest. Collisions are findable in under a
   * million random ids, and every collision was one of two real money faults:
   *
   *  - two *different* players colliding: the second reaches the wallet with a key
   *    already spent, so it is refused as an idempotency conflict -- and refused again
   *    on every retry, forever, because the collision never goes away. The player is
   *    permanently locked out of a reward they earned.
   *  - one player, two rewards colliding: the wallet *replays* the first credit, so the
   *    second reward is recorded as claimed and never paid. Silent under-payment.
   *
   * Now a truncated sha256. The pair that collided under the old digest is pinned in the
   * tests so this cannot quietly regress.
   */
  return stableRef("claim", userId, rewardCode, periodKey);
}

/** UTC period key, so a repeatable reward cannot be claimed twice in a window. */
export function periodKey(now: Date, windowHours: number): string {
  const bucket = Math.floor(now.getTime() / (windowHours * 3_600_000));
  return `p${bucket.toString(36)}`;
}
