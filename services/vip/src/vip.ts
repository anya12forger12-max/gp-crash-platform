import Decimal from "decimal.js";

export interface TierRow {
  id: number;
  name: string;
  level: number;
  minWager: string;
  rakebackPercent: string;
  loyaltyCoinRate: string;
}

export interface ProgressRow {
  userId: string;
  tierId: number;
  totalWagered: string;
  rakebackAccrued: string;
  loyaltyCoins: string;
}

function dec(value: string): Decimal {
  try {
    const d = new Decimal(value || "0");
    return d.isFinite() ? d : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
}

/** The highest tier whose `min_wager` the account has reached. */
export function currentTier(tiers: TierRow[], totalWagered: string): TierRow {
  const wagered = dec(totalWagered);
  const sorted = [...tiers].sort((a, b) => a.level - b.level);
  let chosen = sorted[0];
  for (const tier of sorted) {
    if (wagered.gte(dec(tier.minWager))) chosen = tier;
  }
  return chosen ?? { id: 0, name: "Bronze", level: 1, minWager: "0", rakebackPercent: "0", loyaltyCoinRate: "0" };
}

export interface TierProgress {
  tier: TierRow;
  next: TierRow | null;
  totalWagered: string;
  /** 0..100 — how far the account is to the next tier. */
  percentToNext: number;
  wageredToNext: string;
}

/**
 * Progress toward the next tier. The percentage is relative to the *band* the
 * account sits in (previous tier's floor -> next tier's requirement), not from
 * zero: otherwise a long-standing high roller always reads 100% and stops
 * showing any movement.
 */
export function progressTo(tiers: TierRow[], totalWagered: string): TierProgress {
  const wagered = dec(totalWagered);
  const sorted = [...tiers].sort((a, b) => a.level - b.level);
  const tier = currentTier(sorted, totalWagered);
  const next = sorted.find((t) => t.level > tier.level) ?? null;
  if (!next) {
    return { tier, next: null, totalWagered: wagered.toFixed(8), percentToNext: 100, wageredToNext: "0" };
  }
  const floor = dec(tier.minWager);
  const target = dec(next.minWager);
  const band = target.minus(floor);
  const into = wagered.minus(floor);
  const percent = band.gt(0) ? Number(into.div(band).times(100).toFixed(2)) : 100;
  const remaining = target.minus(wagered);
  return {
    tier,
    next,
    totalWagered: wagered.toFixed(8),
    percentToNext: Math.max(0, Math.min(100, percent)),
    wageredToNext: (remaining.gt(0) ? remaining : new Decimal(0)).toFixed(8),
  };
}

/**
 * House edge retained by the platform for one settled bet.
 *
 * 05_SERVICE_LOGIC.md accrues rakeback on `amount × house_edge`, not on the
 * gross stake or the payout. A lost bet has the full stake as its edge; a bet
 * paid above stake has no edge and therefore earns no rakeback.
 */
export function houseEdgeFor(amount: string, payout: string): string {
  const edge = dec(amount).minus(dec(payout));
  if (edge.lte(0)) return "0";
  return edge.toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

/** Rakeback earned from a settled bet's house edge, at the account's current tier rate. */
export function rakebackFor(houseEdge: string, rakebackPercent: string): string {
  const edge = dec(houseEdge);
  if (edge.lte(0)) return "0";
  return edge.mul(dec(rakebackPercent)).div(100).toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

/** Loyalty coins awarded on a rakeback claim, at the tier's coin rate. */
export function loyaltyFor(rakebackAmount: string, coinRate: string): string {
  const rakeback = dec(rakebackAmount);
  if (rakeback.lte(0)) return "0";
  return rakeback.mul(dec(coinRate)).toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}
