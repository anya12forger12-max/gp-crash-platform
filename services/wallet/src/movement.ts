import type Decimal from "decimal.js";

/**
 * The account mapping for every wallet movement.
 *
 * Double entry is not a formality: a movement that does not say where the money
 * came from or went to cannot be reconciled, and cannot be proved to a regulator.
 * Each type names the player-side account and the contra that balances it, so the
 * pairing is data rather than something each call site re-derives.
 *
 * The pairings, and the reasoning behind the ones that are not obvious:
 *
 *   deposit              chips issued for cash, so the platform's revenue account
 *                        is debited by the same amount.
 *   bet                  a stake leaves the player's balance while the round runs,
 *                        so it moves into ESCROW_LOCK.
 *   payout               the stake and its winnings return, so ESCROW_LOCK is
 *                        debited by the payout.
 *   bet_refund           the same, for a stake returned without a round.
 *   withdrawal           chips redeemed for cash, so revenue is credited.
 *   withdrawal_reversal  a cancelled payout returns the chips.
 *   rakeback             a share of bets paid back.
 *   referral_commission  drawn from the affiliate pool rather than revenue,
 *                        because the money was already earmarked as commission.
 *   adjustment           an operator correction, so revenue is the only honest
 *                        contra with no more specific home.
 *
 * ---- ESCROW_LOCK IS A NET POSITION, NOT A HOLDING ACCOUNT ----
 *
 * It is tempting to model escrow as "stakes currently held" and expect it to
 * return to zero each round. It cannot, because a payout is stake *plus*
 * winnings and a single `payout` amount does not carry the split between them.
 * So the whole payout is drawn from escrow, and a win larger than the stake
 * drives the account negative.
 *
 * That is not a modelling error, it is the correct reading: ESCROW_LOCK is the
 * **net in-flight wagering position**, and a negative balance means the house
 * currently owes players more than players have staked. The whole system still
 * nets to zero:
 *
 *     deposit 50   USER_MAIN +50   REVENUE  -50
 *     bet     20   USER_MAIN -20   ESCROW   +20
 *     payout  40   USER_MAIN +40   ESCROW   -40
 *                 ----------------  ---------
 *     totals        USER_MAIN  +70  ESCROW -20  REVENUE -50   sum 0
 *
 * Making it stake-aware would need the route to carry the stake as well as the
 * payout, and would make the invariant depend on a second field being correct.
 * A net account needs only the amount that actually moved.
 *
 * The system-account freedom to go negative is why migration 004 scoped the
 * non-negative CHECK to accounts that have a user_id.
 */
export type MovementType =
  | "deposit"
  | "withdrawal"
  | "withdrawal_reversal"
  | "bet"
  | "bet_refund"
  | "payout"
  | "rakeback"
  | "referral_commission"
  | "adjustment";

/** the journal reference namespace for ordinary wallet movements */
export const MOVEMENT_REFERENCE_TYPE = "MOVEMENT";

export interface MovementMapping {
  playerAccount: "USER_MAIN" | "USER_BONUS";
  contraAccount: "ESCROW_LOCK" | "PLATFORM_REVENUE" | "AFFILIATE_POOL";
}

const M: Record<MovementType, MovementMapping> = {
  deposit: { playerAccount: "USER_MAIN", contraAccount: "PLATFORM_REVENUE" },
  withdrawal: { playerAccount: "USER_MAIN", contraAccount: "PLATFORM_REVENUE" },
  withdrawal_reversal: { playerAccount: "USER_MAIN", contraAccount: "PLATFORM_REVENUE" },
  bet: { playerAccount: "USER_MAIN", contraAccount: "ESCROW_LOCK" },
  bet_refund: { playerAccount: "USER_MAIN", contraAccount: "ESCROW_LOCK" },
  payout: { playerAccount: "USER_MAIN", contraAccount: "ESCROW_LOCK" },
  rakeback: { playerAccount: "USER_MAIN", contraAccount: "PLATFORM_REVENUE" },
  referral_commission: { playerAccount: "USER_MAIN", contraAccount: "AFFILIATE_POOL" },
  adjustment: { playerAccount: "USER_MAIN", contraAccount: "PLATFORM_REVENUE" },
};

export function movementMapping(type: MovementType): MovementMapping {
  const mapping = M[type];
  // A type with no mapping is a programming error. Admitting it as "no journal
  // required" would reintroduce exactly the bypass this table exists to remove,
  // so an unknown type must fail loudly at the boundary.
  if (!mapping) throw new Error(`no account mapping for movement type "${type}"`);
  return mapping;
}

export const MOVEMENT_TYPES = Object.keys(M) as MovementType[];

export interface MovementLine {
  accountType: string;
  userId?: string;
  amount: string;
}

/** The two journal lines for a movement, balanced by construction. */
export function movementLines(type: MovementType, userId: string, signed: Decimal): MovementLine[] {
  const m = movementMapping(type);
  return [
    { accountType: m.playerAccount, userId, amount: signed.toFixed(8) },
    { accountType: m.contraAccount, amount: signed.negated().toFixed(8) },
  ];
}
