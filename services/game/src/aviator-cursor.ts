import type { AviatorCursorPayload, Money } from "@gp/shared-types";
import type { BetCursor } from "./repo.js";

/**
 * Cursors are opaque base64 JSON, not signed tickets, so their fields are
 * attacker-controlled. Ids are compared against Postgres `uuid` columns and
 * timestamps against `timestamptz`; passing a malformed value straight through
 * turns a bad cursor into a 500 from the driver (`22P02`). Validate and
 * normalise here so a malformed cursor stays a 422 and never reaches a query.
 */
const CURSOR_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cursorInstant(value: string): string | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * `decodeAviatorCursor` keeps createdAt optional because `top` cursors may be
 * score-based. The two time-ordered collections here require it; reject a
 * well-formed but unusable cursor instead of silently starting from page one.
 */
export function timeCursor(payload: AviatorCursorPayload | null): BetCursor | null {
  if (!payload?.createdAt) return null;
  const createdAt = cursorInstant(payload.createdAt);
  if (!createdAt || !CURSOR_UUID.test(payload.id)) return null;
  return { createdAt, id: payload.id };
}

export type TopCursor = {
  multiplier: Money;
  payout: Money;
  createdAt: string;
  id: string;
};

/** Top-wins resumes on the same (multiplier, payout, createdAt, id) sort key. */
export function topCursor(payload: AviatorCursorPayload | null): TopCursor | null {
  if (!payload) return null;
  if (!CURSOR_UUID.test(payload.id)) return null;
  // An older top cursor may not carry createdAt; epoch keeps it usable.
  const createdAt = payload.createdAt ? cursorInstant(payload.createdAt) : new Date(0).toISOString();
  if (!createdAt) return null;
  return {
    multiplier: payload.multiplier ?? "0",
    payout: payload.payout ?? "0",
    createdAt,
    id: payload.id,
  };
}
