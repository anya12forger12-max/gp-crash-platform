import Decimal from "decimal.js";

/**
 * Referral maths, kept free of I/O so the rules can be unit tested directly.
 *
 * 05_SERVICE_LOGIC.md: "On `bet.settled`: for each referrer in chain,
 * `commission = amount × commission_percent`". 03_DATABASE.md stores the percent
 * per relation, so a tier's rate is frozen at the moment the user was referred.
 */

/** Default ladder, matching OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md §E. */
export const DEFAULT_TIER_PERCENTS = ["5.00", "2.00", "0.50"];

export function parseTierPercents(raw: string | undefined, maxTiers: number): string[] {
  const parts = (raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const ladder = (parts.length > 0 ? parts : DEFAULT_TIER_PERCENTS).slice(0, Math.max(1, maxTiers));
  return ladder.map((p) => {
    // `new Decimal("abc")` THROWS rather than yielding NaN, so a typo in
    // REFERRAL_TIER_PERCENTS must be caught here or the service dies at boot.
    let d: Decimal;
    try {
      d = new Decimal(p || "0");
    } catch {
      // uniform 2dp so a bad env value is indistinguishable from an explicit 0
      return "0.00";
    }
    if (!d.isFinite() || d.isNegative() || d.gt(100)) return "0.00";
    return d.toFixed(2);
  });
}

/**
 * Commission for one tier: `stake × percent / 100`, rounded down to 8dp.
 *
 * `commission_percent` is stored as a percentage ("5.00" = five percent), so
 * the division by 100 is essential — multiplying by the raw percent would pay
 * 100x the intended commission.
 */
export function commissionFor(stake: string, percent: string): string {
  let amount: Decimal;
  let rate: Decimal;
  try {
    amount = new Decimal(stake);
    rate = new Decimal(percent);
  } catch {
    return "0";
  }
  if (!amount.isFinite() || !rate.isFinite() || amount.lte(0) || rate.lte(0)) return "0";
  return amount.mul(rate).div(100).toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

/**
 * Unambiguous code alphabet: no 0/O/1/I/L, so a code read aloud or retyped from
 * a referral link is not corrupted.
 */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export function generateCode(randomBytes: (n: number) => Uint8Array): string {
  // Rejection sampling rather than plain modulo: 29 does not divide 256, so
  // modulo would make the first few alphabet letters measurably more likely
  // and shrink the effective search space of a referral code.
  const limit = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
  let out = "";
  for (let round = 0; out.length < CODE_LENGTH; round++) {
    if (round > 64) throw new Error("referral code random source returned no usable bytes");
    for (const byte of randomBytes(CODE_LENGTH - out.length)) {
      if (byte >= limit) continue;
      out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      if (out.length === CODE_LENGTH) break;
    }
  }
  return out;
}

export function normaliseCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  return new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(code);
}

export interface Relation {
  referrerId: string;
  referredId: string;
  tierLevel: number;
  commissionPercent: string;
}

/**
 * Build the referral chain for a newly registered user: level 1 is the owner of
 * the supplied code, and each further level walks up the existing chain, capped
 * at `maxTiers` (05_SERVICE_LOGIC.md "walk up referrer chain up to configured
 * depth").
 *
 * Self-referral is rejected: same user, or the same person via a code they
 * already own. The caller additionally rejects same-device self-referral.
 */
export function buildChain(
  newUserId: string,
  codeOwnerId: string,
  ladder: string[],
  existingRelations: Array<{ referrerId: string; referredId: string; tierLevel: number; commissionPercent: string }>,
): Relation[] {
  if (codeOwnerId === newUserId) return [];

  const chain: Relation[] = [{ referrerId: codeOwnerId, referredId: newUserId, tierLevel: 1, commissionPercent: ladder[0]! }];

  // walk upwards: the owner's own referrer becomes tier 2, and so on
  const byReferred = new Map(existingRelations.map((r) => [r.referredId, r]));
  const seen = new Set<string>([newUserId, codeOwnerId]);
  let current = codeOwnerId;

  for (let level = 2; level <= ladder.length; level++) {
    const parent = byReferred.get(current);
    if (!parent) break;
    // cycle guard: corrupt data must not loop forever
    if (seen.has(parent.referrerId)) break;
    seen.add(parent.referrerId);
    chain.push({
      referrerId: parent.referrerId,
      referredId: newUserId,
      tierLevel: level,
      // inherit the ancestor's frozen rate, not this level's default, so the
      // payout for a given ancestor does not change as the chain grows
      commissionPercent: parent.commissionPercent,
    });
    current = parent.referrerId;
  }
  return chain;
}
