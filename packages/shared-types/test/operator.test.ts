import { describe, expect, it } from "vitest";
import {
  createOperatorCallback,
  deterministicOperatorEventId,
  isRetryableCallbackStatus,
  operatorRetryDelayMs,
  operatorCallbackBodySchema,
  operatorLaunchBodySchema,
  operatorSignatureHeader,
  signLaunchToken,
  verifyLaunchToken,
  verifyOperatorSignature,
  type OperatorLaunchClaims,
} from "../src/operator.js";

const USER = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const BET = "4d3b9d0e-1a2f-4c8e-9f31-7c1b2a3d4e5f";
const ROUND = "a1b2c3d4-0000-4000-8000-000000000001";
const EVENT = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const SECRET = "t".repeat(32);
const OPERATOR = "operator-1";

function claims(overrides: Partial<OperatorLaunchClaims> = {}): OperatorLaunchClaims {
  return {
    sub: USER,
    operatorId: OPERATOR,
    iat: 1000,
    exp: 1060,
    jti: EVENT,
    nonce: "0f8e7d6c",
    ...overrides,
  };
}

describe("operator launch tokens", () => {
  it("round trips a signed assertion", () => {
    const token = signLaunchToken(claims(), SECRET);
    expect(verifyLaunchToken(token, SECRET, OPERATOR, 1001)).toMatchObject({
      sub: USER,
      operatorId: OPERATOR,
      jti: EVENT,
    });
  });

  it("rejects tampering, wrong secrets and wrong operators", () => {
    const token = signLaunchToken(claims(), SECRET);
    const parts = token.split(".");
    const payload = parts[0] ?? "";
    const signature = parts[1] ?? "";
    const tampered = `${Buffer.from(JSON.stringify(claims({ sub: BET }))).toString("base64url")}.${signature}`;
    expect(verifyLaunchToken(tampered, SECRET, OPERATOR, 1001)).toBeNull();
    expect(verifyLaunchToken(token, "a-different-secret", OPERATOR, 1001)).toBeNull();
    expect(verifyLaunchToken(token, SECRET, "other-operator", 1001)).toBeNull();
    expect(payload.length).toBeGreaterThan(0);
  });

  it("refuses expired and not-yet-valid tokens", () => {
    const token = signLaunchToken(claims(), SECRET);
    expect(verifyLaunchToken(token, SECRET, OPERATOR, 1060)).toBeNull();
    expect(verifyLaunchToken(token, SECRET, OPERATOR, 999)).toBeNull();
  });

  it("refuses malformed tokens", () => {
    expect(verifyLaunchToken("only-one-part", SECRET, OPERATOR, 1000)).toBeNull();
    expect(verifyLaunchToken("a.b.c", SECRET, OPERATOR, 1000)).toBeNull();
    expect(verifyLaunchToken(`${Buffer.from("not json").toString("base64url")}.${"a".repeat(43)}`, SECRET, OPERATOR, 1000)).toBeNull();
  });

  it("validates the launch request shape", () => {
    expect(operatorLaunchBodySchema.safeParse({ userId: USER, sessionId: BET }).success).toBe(true);
    expect(operatorLaunchBodySchema.safeParse({ userId: "not-a-uuid" }).success).toBe(false);
  });
});

describe("operator settlement callbacks", () => {
  it("signs and verifies against the exact raw body", () => {
    const body = JSON.stringify({
      type: "debit",
      eventId: EVENT,
      betId: BET,
      roundId: ROUND,
      userId: USER,
      amount: "10.00000000",
      occurredAt: "2026-11-28T00:00:00.000Z",
    });
    const header = operatorSignatureHeader(body, SECRET, 1000);
    expect(verifyOperatorSignature(body, header, SECRET, 300, 1100)).toBe(true);
    expect(verifyOperatorSignature(`${body} `, header, SECRET, 300, 1100)).toBe(false);
    expect(verifyOperatorSignature(body, header, SECRET, 50, 1100)).toBe(false);
    expect(verifyOperatorSignature(body, "malformed", SECRET, 300, 1000)).toBe(false);
  });

  it("keeps money as an 8-decimal string and ids as UUIDs", () => {
    const valid = {
      type: "credit",
      eventId: EVENT,
      betId: BET,
      roundId: ROUND,
      userId: USER,
      amount: "12.34000000",
      occurredAt: "2026-11-28T00:00:00.000Z",
    };
    expect(operatorCallbackBodySchema.safeParse(valid).success).toBe(true);
    expect(operatorCallbackBodySchema.safeParse({ ...valid, amount: 12.34 }).success).toBe(false);
    expect(operatorCallbackBodySchema.safeParse({ ...valid, amount: "12.34" })).toMatchObject({
      success: true,
      data: { amount: "12.34000000" },
    });
    expect(operatorCallbackBodySchema.safeParse({ ...valid, amount: "not-money" }).success).toBe(false);
    expect(operatorCallbackBodySchema.safeParse({ ...valid, betId: 42 }).success).toBe(false);
    expect(operatorCallbackBodySchema.safeParse({ ...valid, type: "topup" }).success).toBe(false);
    expect(operatorCallbackBodySchema.safeParse({ ...valid, occurredAt: "yesterday" }).success).toBe(false);
  });

  it("builds a valid notification from authoritative values only", () => {
    const callback = createOperatorCallback({
      type: "rollback",
      betId: BET,
      roundId: ROUND,
      userId: USER,
      amount: "10.00000000",
    });
    expect(callback.type).toBe("rollback");
    expect(callback.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(callback.amount).toBe("10.00000000");
    expect(createOperatorCallback({
      type: "debit",
      betId: BET,
      roundId: ROUND,
      userId: USER,
      amount: "10.5",
    }).amount).toBe("10.50000000");
  });

  it("derives a stable UUIDv4-shaped id for event redelivery", () => {
    const first = deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND });
    expect(deterministicOperatorEventId({ type: "debit", betId: BET, roundId: ROUND })).toBe(first);
    expect(deterministicOperatorEventId({ type: "credit", betId: BET, roundId: ROUND })).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(createOperatorCallback({
      type: "debit", betId: BET, roundId: ROUND, userId: USER, amount: "10.00000000", eventId: first,
    }).eventId).toBe(first);
  });

  it("caps exponential retry backoff", () => {
    expect(operatorRetryDelayMs(0, 1000)).toBe(1000);
    expect(operatorRetryDelayMs(3, 1000)).toBe(8000);
    expect(operatorRetryDelayMs(20, 1000)).toBe(60_000);
  });

  it("classifies retries without ever treating a deterministic 4xx as retryable", () => {
    expect(isRetryableCallbackStatus(408)).toBe(true);
    expect(isRetryableCallbackStatus(429)).toBe(true);
    expect(isRetryableCallbackStatus(500)).toBe(true);
    expect(isRetryableCallbackStatus(503)).toBe(true);
    expect(isRetryableCallbackStatus(400)).toBe(false);
    expect(isRetryableCallbackStatus(401)).toBe(false);
    expect(isRetryableCallbackStatus(404)).toBe(false);
    expect(isRetryableCallbackStatus(422)).toBe(false);
  });
});
