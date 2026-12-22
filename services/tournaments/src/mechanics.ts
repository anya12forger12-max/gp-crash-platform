import Decimal from "decimal.js";

import { checkMoney, stableRef, toDecimal } from "@gp/shared-types";

/**
 * Tournament mechanics as pure functions.
 *
 * Three things are decided here and nowhere else, because each of them is a place
 * where a plausible-looking implementation quietly loses or creates money:
 *
 *   1. **Entry** — a player joins by paying a stake, and that stake goes into the
 *      prize pool. Debiting on entry and never refunding is what makes the pool
 *      real rather than a promise.
 *   2. **Ranking** — by winnings, ties broken deterministically. An unstable
 *      ranking means two runs of the same settlement pay different people.
 *   3. **Settlement** — exactly once, whatever the trigger. A timer firing while
 *      an operator also clicks "settle" must pay the same prizes once, not twice.
 *
 * A prize is a *winning*, so it is paid to `USER_MAIN` and is withdrawable. That
 * is the deliberate difference from a reward: rewards credit `USER_BONUS` because
 * they are promotional, prizes credit cash because they are winnings.
 */

export type TournamentStatus = "open" | "running" | "finished" | "settled" | "cancelled";

export interface Tournament {
  id: string;
  code: string;
  name: string;
  entryFee: string;
  prizePool: string;
  maxEntries: number;
  startsAt: string;
  endsAt: string;
  status: TournamentStatus;
  /** top-N share of the pool each place receives, descending */
  payoutLadder: string[];
  createdAt: string;
}

export interface Standing {
  userId: string;
  username: string | null;
  winnings: string;
  bestMultiplier: string;
  rank: number;
}

export type EntryOutcome =
  | { action: "admit"; fee: string; pool: string; entries: number }
  | { action: "skip"; reason: string }
  | { action: "reject"; code: string; message: string };

export interface EntryInput {
  tournament: Tournament;
  alreadyEntered: boolean;
  currentEntries: number;
  fee: string;
  env: { entryFeeCap: string; maxEntries: number };
  /** from the responsible-gaming service */
  excluded?: boolean;
  /** the player's loss limit and current loss in the window */
  lossLimit?: string;
  netLossInWindow?: string;
  /** the player's current cash balance, so an unaffordable entry is refused */
  balance?: string;
}

export function evaluateEntry(input: EntryInput): EntryOutcome {
  const t = input.tournament;

  // 1. exclusion first, for the same reason as rewards: an entry fee is a
  //    payment, and a self-excluded player must not be able to enter anything
  if (input.excluded) return { action: "skip", reason: "account is excluded" };

  if (t.status !== "open") return { action: "skip", reason: `tournament is ${t.status}` };
  if (input.alreadyEntered) return { action: "skip", reason: "already entered" };
  if (input.currentEntries >= input.env.maxEntries) {
    return { action: "reject", code: "TOURNAMENT_FULL", message: "this tournament is full" };
  }
  if (input.currentEntries >= t.maxEntries) {
    return { action: "reject", code: "TOURNAMENT_FULL", message: "this tournament is full" };
  }

  // 2. the fee, checked against the deployment ceiling as well as the tournament
  const fee = checkMoney(input.fee);
  if (!fee.ok) {
    return { action: "reject", code: "INVALID_ENTRY_FEE", message: "entry fee is not a valid money string" };
  }
  if (fee.value!.isZero()) {
    return { action: "reject", code: "INVALID_ENTRY_FEE", message: "entry fee must be greater than zero" };
  }
  const cap = checkMoney(input.env.entryFeeCap);
  if (cap.ok && fee.value!.gt(cap.value!)) {
    // the catalogue must not be able to set an entry fee above the ceiling
    return {
      action: "reject",
      code: "ENTRY_FEE_EXCEEDS_CEILING",
      message: `entry fee exceeds the ceiling of ${input.env.entryFeeCap}`,
    };
  }
  if (fee.value!.gt(toDecimal(t.entryFee))) {
    return {
      action: "reject",
      code: "ENTRY_FEE_MISMATCH",
      message: "entry fee does not match this tournament",
    };
  }

  // 3. the entry stake is play, so it must respect the loss limit
  const lossLimit = checkMoney(input.lossLimit ?? "", { allowZero: true });
  const netLoss = checkMoney(input.netLossInWindow ?? "0", { allowZero: true });
  if (lossLimit.ok && netLoss.ok) {
    const remaining = toDecimal(lossLimit.value!).minus(toDecimal(netLoss.value!));
    if (remaining.lte(0)) {
      return {
        action: "reject",
        code: "LOSS_LIMIT_REACHED",
        message: "loss limit reached; no entry fee may be staked",
      };
    }
    if (fee.value!.gt(remaining)) {
      return {
        action: "reject",
        code: "ENTRY_EXCEEDS_LOSS_HEADROOM",
        message: "entry fee exceeds the allowance remaining before the loss limit",
      };
    }
  }

  // 4. affordability, so a player cannot enter into a negative balance
  //
  // allowZero, and that detail is the whole bug this fixes. A player with a
  // balance of exactly "0" is the most common unaffordable case there is, and
  // checkMoney rejects zero unless told otherwise -- so the parse failed, the
  // `bal.ok` guard was false, and the entire affordability check was skipped for
  // precisely the players it exists to stop. The wallet's own debit still refused
  // them, so no money moved, but the service-level check was decorative.
  if (input.balance !== undefined) {
    const bal = checkMoney(input.balance, { allowZero: true });
    if (bal.ok && fee.value!.gt(bal.value!)) {
      return {
        action: "reject",
        code: "INSUFFICIENT_BALANCE",
        message: "balance is below the entry fee",
      };
    }
  }

  const pool = toDecimal(t.prizePool).plus(fee.value!);
  return { action: "admit", fee: fee.value!.toFixed(8), pool: pool.toFixed(8), entries: input.currentEntries + 1 };
}

/**
 * Rank by winnings, deterministically.
 *
 * Ties break on best multiplier and then on user id. Without the final tiebreak
 * the order depends on the query plan, so the same data could pay two different
 * players on two runs of the same settlement.
 */
export function rank(standings: Omit<Standing, "rank">[]): Standing[] {
  return [...standings]
    .sort((a, b) => {
      const byWinnings = toDecimal(b.winnings).comparedTo(toDecimal(a.winnings));
      if (byWinnings !== 0) return byWinnings;
      const byMultiplier = toDecimal(b.bestMultiplier).comparedTo(toDecimal(a.bestMultiplier));
      if (byMultiplier !== 0) return byMultiplier;
      return a.userId.localeCompare(b.userId);
    })
    .map((s, i) => ({ ...s, rank: i + 1 }));
}

export interface Payout {
  userId: string;
  rank: number;
  amount: string;
}

export type SettlementResult =
  | { action: "settle"; payouts: Payout[]; distributed: string; undistributed: string }
  | { action: "skip"; reason: string }
  | { action: "reject"; code: string; message: string };

/**
 * Compute prize payouts from a final ranking.
 *
 * The pool is distributed by the ladder's *shares*, and the shares are normalised
 * so a ladder that does not sum to 100% still distributes exactly the pool once,
 * with no dust stranded. Undistributed remainder is reported rather than
 * discarded, so a reconciliation can see it.
 */
export function settle(input: {
  tournament: Tournament;
  standings: Omit<Standing, "rank">[];
  env: { prizeToStakeMinimum: number };
}): SettlementResult {
  const t = input.tournament;

  if (t.status === "settled") return { action: "skip", reason: "already settled" };
  if (t.status === "cancelled") return { action: "skip", reason: "cancelled" };
  if (input.standings.length === 0) {
    return { action: "reject", code: "NO_STANDINGS", message: "cannot settle with no standings" };
  }

  const ranked = rank(input.standings);
  const pool = toDecimal(t.prizePool);

  // The house must fund a documented share. A tournament paying less than it
  // takes is a fee with a leaderboard attached, and that is a different product
  // with a different regulatory reading.
  const staked = toDecimal(t.entryFee).times(ranked.length);
  if (staked.gt(0) && pool.lt(staked.times(input.env.prizeToStakeMinimum))) {
    return {
      action: "reject",
      code: "PRIZE_POOL_BELOW_MINIMUM",
      message: `prize pool is below ${(input.env.prizeToStakeMinimum * 100).toFixed(0)}% of the staked total`,
    };
  }

  const shares = t.payoutLadder.map((s) => toDecimal(s));
  const totalShare = shares.reduce((a, b) => a.plus(b), toDecimal(0));
  if (totalShare.lte(0)) {
    return { action: "reject", code: "INVALID_PAYOUT_LADDER", message: "payout ladder shares sum to zero" };
  }

  const payouts: Payout[] = [];
  let distributed = toDecimal(0);
  let exactDistributed = toDecimal(0);
  for (let place = 0; place < shares.length && place < ranked.length; place++) {
    const share = shares[place]!.div(totalShare);
    // Floor to 8dp, the column type's precision. Rounding a share up can make
    // the sum exceed the pool; residual minor units are allocated explicitly
    // below. The pool itself cannot create more money than it contains.
    const exact = pool.times(share);
    exactDistributed = exactDistributed.plus(exact);
    const amount = exact.toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
    distributed = distributed.plus(amount);
    payouts.push({ userId: ranked[place]!.userId, rank: place + 1, amount });
  }

  // Only units stranded by flooring are dust: floor(exact) loses <1 unit per
  // payout, so the flooring loss bounds the dust. Residual beyond that is
  // unallocated share (fewer ranked players than payout places) and must stay
  // undistributed — allocating per-unit over the whole remainder would spin
  // for billions of iterations on a real pool, and allocating any of it when
  // the shares were exact would overpay the ranked places. Dust units are
  // assigned in deterministic ranked order and can never make
  // distributed > pool: at most the whole units actually remaining.
  const unit = toDecimal("0.00000001");
  const remaining = pool.minus(distributed);
  const flooringLossUnits = exactDistributed
    .minus(distributed)
    .div(unit)
    .toDecimalPlaces(0, Decimal.ROUND_CEIL);
  const remainingUnits = remaining.div(unit).toDecimalPlaces(0, Decimal.ROUND_FLOOR);
  const dustUnits = Math.min(
    flooringLossUnits.toNumber(),
    remainingUnits.toNumber(),
    payouts.length,
  );
  for (let dustIndex = 0; dustIndex < dustUnits; dustIndex++) {
    const payout = payouts[dustIndex % payouts.length]!;
    payout.amount = toDecimal(payout.amount).plus(unit).toFixed(8);
    distributed = distributed.plus(unit);
  }

  const undistributed = pool.minus(distributed);
  return {
    action: "settle",
    payouts,
    distributed: distributed.toFixed(8),
    // reported, never silently dropped: a reconciliation has to be able to see it
    undistributed: undistributed.toFixed(8),
  };
}

/**
 * The settlement's journal reference per prize.
 *
 * Derived from the tournament and the player, so a retried settlement replays
 * each prize rather than paying it again, and a player cannot appear twice for
 * one place.
 */
export function prizeReference(tournamentCode: string, userId: string): string {
  /**
   * This is the wallet idempotency key for a real prize payout, so it has to be
   * collision-free. It was a 32-bit digest, which collides readily, and a collision here
   * is worse than it sounds: two players colliding means the second is refused and
   * re-refused on every retry, so the prize is never paid; one player with two
   * tournaments colliding means the wallet replays the first payout and the second
   * prize is recorded as paid without money ever moving.
   *
   * A truncated sha256, with the colliding pair pinned in the tests.
   */
  return stableRef("prize", tournamentCode, userId);
}
