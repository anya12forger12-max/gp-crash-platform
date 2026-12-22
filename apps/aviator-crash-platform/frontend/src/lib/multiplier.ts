/**
 * Client-side multiplier math.
 *
 * The server is authoritative. The client mirrors the same pure formula
 * (Frontend Design Specification §6: "multiplierAt(elapsed) // same formula
 * as server") only to interpolate smoothly between ticks. Every payout
 * decision still comes from the server.
 *
 *   m(t) = floor(100 * e^(0.00006 * t)) / 100   (t in ms)
 */
export function multiplierAt(elapsedMs: number): number {
  const t = Math.max(0, elapsedMs);
  const value = Math.floor(100 * Math.exp(0.00006 * t)) / 100;
  return Math.max(1, value);
}

export function formatMult(mult: number | string): string {
  return Number(mult).toFixed(2) + "x";
}

export type MultBand = "low" | "mid" | "high";

/** <2x blue, 2x-10x purple, >=10x pink (Frontend Design §4). */
export function multBand(mult: number | string): MultBand {
  const m = Number(mult);
  if (m < 2) return "low";
  if (m < 10) return "mid";
  return "high";
}

export function formatMoney(amount: string | number, currency = "INR", locale = "en-IN"): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return String(amount);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.length === 3 ? currency.toUpperCase() : "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
