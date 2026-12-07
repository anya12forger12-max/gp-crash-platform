/**
 * Decimal-string stake arithmetic for the two crash panels.
 *
 * The canonical money form is an unpadded string with at most eight decimals.
 * `Number()` would turn that into a binary float, so every operation here uses
 * scaled BigInts: the integer value is the stake multiplied by 10^8. This lets
 * the client add two panel stakes and compare them with the published cap
 * without ever inventing a different amount to send to the server.
 *
 * The result is advisory only. The game service remains authoritative for
 * limits, balances and settlement.
 */

export type PanelId = "f" | "s";
export const PANEL_IDS: readonly PanelId[] = ["f", "s"];

/**
 * Quick stake chips from the Aviator frontend design specification. They are
 * absolute canonical decimal strings; the player can still type any valid
 * amount, and the game service remains the authority on the final limit.
 */
export const QUICK_STAKE_AMOUNTS: readonly string[] = ["10", "50", "100", "500"];

const SCALE = 8;
const UNIT = 10n ** BigInt(SCALE);

export function isPanelId(value: unknown): value is PanelId {
  return value === "f" || value === "s";
}

/** Parse a canonical decimal string into 1e8-scaled units, or null if invalid. */
export function parseStake(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(SCALE, "0");
  return BigInt(match[1] ?? "0") * UNIT + BigInt(fraction || "0");
}

export function formatUnits(units: bigint): string {
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const whole = absolute / UNIT;
  const fraction = (absolute % UNIT).toString().padStart(SCALE, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}${fraction ? `.${fraction}` : ""}`;
}

export function isValidStake(value: string): boolean {
  return parseStake(value) !== null;
}

/** Multiply a valid stake by a small whole quick-chip factor, without floats. */
export function multiplyStake(value: string, factor: number): string {
  const parsed = parseStake(value);
  if (parsed === null || !Number.isSafeInteger(factor) || factor < 0) return value;
  return formatUnits(parsed * BigInt(factor));
}

/** Sum stakes without a floating-point conversion; invalid entries read as zero. */
export function addStakes(...values: Array<string | undefined | null>): string {
  let total = 0n;
  for (const value of values) {
    const parsed = parseStake(value ?? "0");
    if (parsed !== null) total += parsed;
  }
  return formatUnits(total);
}

/** -1, 0 or 1; NaN when either side is not a canonical decimal string. */
export function compareStake(left: string, right: string): number {
  const a = parseStake(left);
  const b = parseStake(right);
  if (a === null || b === null) return Number.NaN;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A positive whole count for auto-bet rounds; null when the input is not one. */
export function parseRoundCount(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const count = Number(value.trim());
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}
