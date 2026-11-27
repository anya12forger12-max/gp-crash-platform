import { createHash } from "node:crypto";
import { toDecimal } from "@gp/shared-types";

/**
 * The identity of an idempotent payment request.
 *
 * `Idempotency-Key` promises the *original result*, which only holds if the
 * original request is recognisable. Owner, amount, method, currency and
 * destination are therefore part of the fingerprint: reusing a key with any of
 * those changed is a conflict (02_API.md / REST prompt `IDEMPOTENCY_CONFLICT`),
 * not a replay.
 */
export interface IdempotencyPayload {
  userId: string;
  direction: "deposit" | "withdrawal";
  method: "crypto" | "fiat";
  currency: string;
  amount: string;
  provider: string;
  destination?: Record<string, unknown> | null;
}

/** Stable JSON for a JSONB destination: key order must not change the identity. */
export function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, canonicalJson(object[key])]),
    );
  }
  return value;
}

export function idempotencyFingerprint(input: IdempotencyPayload): string {
  const canonical = [
    input.userId,
    input.direction,
    input.method,
    input.currency,
    input.amount,
    input.provider,
    canonicalJson(input.destination ?? null),
  ];
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function sameAmount(left: string, right: string): boolean {
  try {
    return toDecimal(left).eq(toDecimal(right));
  } catch {
    return false;
  }
}

/**
 * Compare a stored payment to a replayed request.
 *
 * Rows written before the fingerprint column existed are compared field by
 * field, so an older idempotency key still behaves correctly instead of either
 * rejecting every replay or accepting a conflicting one.
 */
export function idempotencyMatches(
  row: {
    userId: string;
    direction: IdempotencyPayload["direction"];
    method: IdempotencyPayload["method"];
    currency: string;
    amount: string;
    provider: string;
    destination: Record<string, unknown> | null;
    idempotencyFingerprint?: string | null;
  },
  input: IdempotencyPayload,
): boolean {
  if (row.idempotencyFingerprint) {
    return row.idempotencyFingerprint === idempotencyFingerprint(input);
  }
  return (
    row.userId === input.userId &&
    row.direction === input.direction &&
    row.method === input.method &&
    row.currency === input.currency &&
    sameAmount(row.amount, input.amount) &&
    row.provider === input.provider &&
    JSON.stringify(canonicalJson(row.destination ?? null)) === JSON.stringify(canonicalJson(input.destination ?? null))
  );
}
