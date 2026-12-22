import Decimal from "decimal.js";

/**
 * Money-amount validation.
 *
 * `toMoney` normalises a Decimal to 8dp but accepts whatever Decimal accepts:
 * negatives, Infinity, and arbitrary precision. For a real-money system that is
 * the wrong default, because a "-5" or "Infinity" reaching an arithmetic helper
 * produces a balance nobody can reconcile.
 *
 * The rule enforced here is deliberately narrow: an amount flowing into or out of
 * a ledger must be finite, strictly positive, and at most 20 integer digits (the
 * column type is NUMERIC(20,8)). Bounds that are business policy -- min bet, max
 * bet, withdrawal limits -- stay in the owning service, because they change with
 * config; this is the invariant that must never be violated.
 */

export const MONEY_MAX_DECIMALS = 8;
export const MONEY_MAX_INTEGER_DIGITS = 12;

/** Decimal string grammar for a canonical non-negative 8dp amount. */
const MONEY_RE = /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/;

export type MoneyProblem = "not_a_string" | "malformed" | "not_finite" | "not_positive" | "too_large";

export interface MoneyCheck {
  ok: boolean;
  value?: Decimal;
  problem?: MoneyProblem;
}

/**
 * Validate an amount without throwing.
 *
 * Used at ingress points, where the right response is a 400 naming the reason
 * rather than a thrown exception that becomes a 500.
 */
export function checkMoney(input: unknown, opts: { allowZero?: boolean } = {}): MoneyCheck {
  if (typeof input !== "string") {
    // numbers are rejected on purpose: money crosses service boundaries as a
    // string so no float rounding can creep in, and accepting a number here
    // would quietly reintroduce exactly that
    return { ok: false, problem: "not_a_string" };
  }
  const trimmed = input.trim();

  // Sign, finiteness and size are decided on the *parsed* value, not on the
  // regex. Doing it the other way round let "0" through despite allowZero=false,
  // because "0" is a legal match for the grammar.
  let value: Decimal;
  try {
    value = new Decimal(trimmed);
  } catch {
    return { ok: false, problem: "malformed" };
  }
  if (!value.isFinite()) return { ok: false, problem: "not_finite" };
  if (value.isNegative()) return { ok: false, problem: "not_positive" };
  if (value.isZero() && !opts.allowZero) return { ok: false, problem: "not_positive" };

  // magnitude, before the grammar check, so an over-long number reports itself
  // as too_large rather than as malformed
  const digits = trimmed.replace(/[^0-9]/g, "");
  if (digits.length > MONEY_MAX_INTEGER_DIGITS + MONEY_MAX_DECIMALS) {
    return { ok: false, problem: "too_large" };
  }
  if (value.abs().greaterThan(new Decimal(10).pow(MONEY_MAX_INTEGER_DIGITS).minus(1))) {
    return { ok: false, problem: "too_large" };
  }

  // grammar last: the exact canonical form this system writes
  if (!MONEY_RE.test(trimmed)) return { ok: false, problem: "malformed" };

  return { ok: true, value };
}

export function isValidMoney(input: unknown, opts: { allowZero?: boolean } = {}): boolean {
  return checkMoney(input, opts).ok;
}

/** A short, client-safe explanation. Never echoes the offending input back. */
export function describeMoneyProblem(problem: MoneyProblem | undefined): string {
  switch (problem) {
    case "not_a_string":
      return "amount must be a decimal string";
    case "not_finite":
      return "amount must be a finite number";
    case "not_positive":
      return "amount must be greater than zero";
    case "too_large":
      return "amount exceeds the maximum supported precision";
    default:
      return "amount is not a valid decimal with up to 8 decimal places";
  }
}

/**
 * Parse or throw. For internal call sites where a bad value is a programming
 * error rather than user input.
 */
export function assertMoney(input: unknown, where = "money"): Decimal {
  const check = checkMoney(input);
  if (!check.ok) {
    throw new Error(`${where}: ${describeMoneyProblem(check.problem)}`);
  }
  return check.value!;
}
