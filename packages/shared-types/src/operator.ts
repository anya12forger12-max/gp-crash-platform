/**
 * Operator settlement bridge contract (17_OPERATOR_INTEGRATION.md).
 *
 * These are deliberately leaf-importable: the web app must never pull server
 * HMAC helpers into the browser bundle. Services import `@gp/shared-types`
 * normally; the player SPA keeps using leaf imports such as
 * `@gp/shared-types/money`.
 *
 * Nothing in this module writes a balance. The bridge only signs launch
 * assertions and describes settlement notifications that the authoritative
 * wallet/game transaction emits after it commits.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { idSchema, moneySchema } from "./api.js";
import { safeEqualHex } from "./crypto.js";
import { toDecimal } from "./money.js";

export const OPERATOR_EVENT_TYPES = ["debit", "credit", "rollback"] as const;
export const operatorEventTypeSchema = z.enum(OPERATOR_EVENT_TYPES);
export type OperatorEventType = (typeof OPERATOR_EVENT_TYPES)[number];

export const operatorLaunchBodySchema = z.object({
  userId: idSchema,
  returnUrl: z.string().optional(),
  sessionId: idSchema.optional(),
});
export type OperatorLaunchBody = z.infer<typeof operatorLaunchBodySchema>;

export interface OperatorLaunchClaims {
  sub: string;
  operatorId: string;
  iat: number;
  exp: number;
  jti: string;
  nonce: string;
  returnUrl?: string;
  sessionId?: string;
}

export interface OperatorLaunchResponse {
  launchToken: string;
  expiresAt: string;
  launchUrl: string;
}

/**
 * Settlement notifications use the canonical 8dp wire form. Internal game
 * events carry validated money such as `"10"`, so the boundary pads it rather
 * than silently dropping a callback whose amount is not already 8dp. Invalid
 * values still fail `moneySchema` before the transform runs.
 */
export const operatorMoneySchema = moneySchema.transform((v) => toDecimal(v).toFixed(8));

export const operatorCallbackBodySchema = z.object({
  type: operatorEventTypeSchema,
  eventId: idSchema,
  betId: idSchema,
  roundId: idSchema,
  userId: idSchema,
  amount: operatorMoneySchema,
  occurredAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "invalid ISO-8601 timestamp"),
});
export type OperatorCallbackBody = z.infer<typeof operatorCallbackBodySchema>;

export type OperatorOutboxStatus = "pending" | "delivered" | "dead";

export interface OperatorOutboxEntry {
  id: string;
  betId: string;
  roundId: string;
  userId: string;
  type: OperatorEventType;
  amount: string;
  status: OperatorOutboxStatus;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

/** Short-lived, single-use launch assertion. No money or role claims. */
export function signLaunchToken(
  claims: OperatorLaunchClaims,
  secret: string,
): string {
  const payload = base64url(JSON.stringify(claims));
  return `${payload}.${base64url(hmacHex(secret, payload))}`;
}

/**
 * Verifies signature and expiry. Replay protection (the `jti` Redis SET NX) is
 * the caller's job; this helper stays pure so it can be unit tested.
 */
export function verifyLaunchToken(
  token: string,
  secret: string,
  expectedOperatorId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): OperatorLaunchClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;

  const expected = base64url(hmacHex(secret, payload));
  if (!safeEqualHex(signature, expected)) return null;

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) return null;

  const c = claims as Partial<OperatorLaunchClaims>;
  if (
    typeof c.sub !== "string" ||
    typeof c.operatorId !== "string" ||
    c.operatorId !== expectedOperatorId ||
    typeof c.iat !== "number" ||
    typeof c.exp !== "number" ||
    typeof c.jti !== "string" ||
    typeof c.nonce !== "string"
  ) return null;
  if (!Number.isFinite(c.iat) || !Number.isFinite(c.exp)) return null;
  if (nowSeconds < c.iat || nowSeconds >= c.exp) return null;

  return c as OperatorLaunchClaims;
}

/** Signature header value for an outbound settlement callback. */
export function operatorSignatureHeader(
  rawBody: string,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
): string {
  return `t=${timestampSeconds},v1=${hmacHex(secret, `${timestampSeconds}.${rawBody}`)}`;
}

/** Constant-time verification of an operator signature header. */
export function verifyOperatorSignature(
  rawBody: string,
  header: string,
  secret: string,
  maxSkewSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!match) return false;
  const rawTimestamp = match[1];
  const providedSignature = match[2];
  if (!rawTimestamp || !providedSignature) return false;
  const timestamp = Number(rawTimestamp);
  if (!Number.isSafeInteger(timestamp)) return false;
  if (Math.abs(nowSeconds - timestamp) > maxSkewSeconds) return false;
  const expected = hmacHex(secret, `${timestamp}.${rawBody}`);
  return safeEqualHex(providedSignature, expected);
}

/** Transport/5xx failures retry; deterministic 4xx failures dead-letter. */
export function isRetryableCallbackStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function newOperatorEventId(): string {
  return randomUUID();
}

/**
 * A stable v4-shaped UUID for one authoritative bet settlement. Event-bus
 * redelivery must reuse the same callback id; otherwise the outbox would write
 * a second row and the operator would receive the same settlement twice.
 */
export function deterministicOperatorEventId(input: {
  type: OperatorEventType;
  betId: string;
  roundId: string;
}): string {
  const chars = createHash("sha256")
    .update(`operator:${input.type}:${input.betId}:${input.roundId}`)
    .digest("hex")
    .slice(0, 32)
    .split("");
  chars[12] = "4";
  chars[16] = ((Number.parseInt(chars[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const h = chars.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Build a settlement notification from already-authoritative values. */
export function createOperatorCallback(input: {
  type: OperatorEventType;
  betId: string;
  roundId: string;
  userId: string;
  amount: string;
  occurredAt?: string;
  eventId?: string;
}): OperatorCallbackBody {
  return operatorCallbackBodySchema.parse({
    type: input.type,
    eventId: input.eventId ?? newOperatorEventId(),
    betId: input.betId,
    roundId: input.roundId,
    userId: input.userId,
    amount: input.amount,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
  });
}

/**
 * Exponential backoff with a fixed ceiling. Pure so the dispatcher's retry
 * policy can be tested without timers or network calls.
 */
export function operatorRetryDelayMs(
  attempts: number,
  baseMs: number,
  maxMs = 60_000,
): number {
  if (!Number.isSafeInteger(attempts) || attempts < 0) return baseMs;
  return Math.min(maxMs, baseMs * 2 ** attempts);
}
