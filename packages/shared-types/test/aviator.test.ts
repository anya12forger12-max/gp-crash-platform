import { describe, expect, it } from "vitest";
import {
  AVIATOR_ERROR_CODES,
  AVIATOR_ERROR_STATUS,
  AVIATOR_PROTOCOL_VERSION,
  assertAviatorPhaseTransition,
  canAdvanceAviatorPhase,
  aviatorClientMessageSchema,
  aviatorCursorPayloadSchema,
  aviatorFairnessVerifyResponseSchema,
  aviatorFairnessVerifySchema,
  aviatorOperatorBlockSchema,
  aviatorOperatorConfigSchema,
  aviatorOperatorLaunchResponseSchema,
  aviatorOperatorLaunchSchema,
  aviatorOperatorLimitsSchema,
  aviatorOperatorRoundsQuerySchema,
  aviatorRollbackBodySchema,
  aviatorServerFrameSchema,
  aviatorSignature,
  aviatorSnapshotSchema,
  aviatorStateFromPlatform,
  aviatorWalletBodySchema,
  aviatorWalletBalanceRequestSchema,
  aviatorWalletResponseSchema,
  decodeAviatorCursor,
  encodeAviatorCursor,
  platformErrorCode,
  verifyAviatorSignature,
} from "../src/index.js";

const UUID = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";

describe("reference Aviator protocol", () => {
  it("accepts each client intent with a reqId echo field", () => {
    const messages = [
      { t: "bet", reqId: "c7a1", panel: 1, amount: "100.00000000", autoCashout: "1.50" },
      { t: "cancel_bet", reqId: "c7a2", betId: UUID },
      { t: "cashout", reqId: "c7a3", betId: UUID },
      { t: "auto_start", reqId: "c7a4", panel: 2, amount: "10.00000000", rounds: 5, stopRules: { balanceBelow: "50.00000000" } },
      { t: "auto_stop", reqId: "c7a5", panel: 2 },
      { t: "chat", reqId: "c7a6", text: "nice flight" },
      { t: "ping", ts: 1764000000000 },
    ];
    for (const message of messages) {
      expect(aviatorClientMessageSchema.safeParse(message).success).toBe(true);
    }
  });

  it("refuses malformed intents instead of coercing money or panels", () => {
    expect(aviatorClientMessageSchema.safeParse({ t: "bet", reqId: "x", panel: 3, amount: "100.00000000" }).success).toBe(false);
    expect(aviatorClientMessageSchema.safeParse({ t: "bet", reqId: "x", panel: 1, amount: 100 }).success).toBe(false);
    expect(aviatorClientMessageSchema.safeParse({ t: "bet", reqId: "x", panel: 1, amount: "100.00000000", autoCashout: "0.90" }).success).toBe(false);
    expect(aviatorClientMessageSchema.safeParse({ t: "auto_start", reqId: "x", panel: 1, amount: "10.00000000", rounds: 0 }).success).toBe(false);
  });

  it("models the snapshot with the five reference states and hidden outcome", () => {
    const parsed = aviatorSnapshotSchema.safeParse({
      t: "snapshot",
      v: AVIATOR_PROTOCOL_VERSION,
      serverTime: 1764000000123,
      round: { id: UUID, state: "FLYING", seedHash: "abc123", flightStart: 1763999996000 },
      balance: { amount: "1500.00000000", currency: "INR" },
      myBets: [{ betId: UUID, panel: 1, amount: "100.00000000", autoCashout: "1.50", status: "placed" }],
      history: ["1.23", "4.80", "2.05", "1.00", "12.40"],
      limits: { minBet: "10.00000000", maxBet: "500.00000000", maxWin: "50000.00000000" },
    });
    expect(parsed.success).toBe(true);
    // Unknown fields are ignored, not fatal (the prompt's compatibility rule), but
    // an in-flight outcome must never survive into the emitted snapshot.
    const withLeak = aviatorSnapshotSchema.parse({
      ...parsed.data,
      round: { id: UUID, state: "FLYING", seedHash: "abc", crashPoint: "3.12" },
    });
    expect((withLeak.round as Record<string, unknown>).crashPoint).toBeUndefined();
  });

  it("maps reference errors onto canonical platform codes exactly once", () => {
    for (const code of Object.values(AVIATOR_ERROR_CODES)) {
      expect(typeof platformErrorCode(code)).toBe("string");
      expect(AVIATOR_ERROR_STATUS[code]).toBeGreaterThanOrEqual(200);
    }
    expect(platformErrorCode("NOT_IN_BETTING_PHASE")).toBe("BET_WINDOW_CLOSED");
    expect(platformErrorCode("ROUND_CRASHED")).toBe("ROUND_CRASHED");
    expect(platformErrorCode("WALLET_UNAVAILABLE")).toBe("SERVICE_UNAVAILABLE");
    // The Aviator reference matrix overrides the shared 02_API matrix on this adapter:
    // a low balance is 402, matching the reference flow.
    expect(AVIATOR_ERROR_STATUS.INSUFFICIENT_FUNDS).toBe(402);
  });

  it("validates fairness, wallet and operator launch payloads", () => {
    expect(aviatorFairnessVerifySchema.safeParse({ serverSeed: "a".repeat(64), clientSeed: "x1y2z3" }).success).toBe(true);
    expect(aviatorWalletBodySchema.safeParse({ txId: "tx_5521", playerId: UUID, amount: "100.00000000", currency: "INR" }).success).toBe(true);
    expect(aviatorWalletBodySchema.safeParse({ txId: "tx_5521", playerId: UUID, amount: "100.5", currency: "INR" }).success).toBe(true);
    expect(aviatorRollbackBodySchema.safeParse({ txId: "tx_5523", originalTxId: "tx_5521", reason: "ROUND_VOIDED" }).success).toBe(true);
    expect(aviatorOperatorLaunchSchema.safeParse({ operatorId: "op_123", playerId: UUID, currency: "INR", language: "en", mode: "demo" }).success).toBe(true);
    const real = aviatorOperatorLaunchSchema.parse({ operatorId: "op_123", playerId: UUID, currency: "INR", language: "en", mode: "real" });
    expect(real.mode).toBe("play");
    expect(aviatorWalletBalanceRequestSchema.safeParse({ txId: "tx_1", playerId: UUID, currency: "INR" }).success).toBe(true);
    expect(aviatorWalletResponseSchema.safeParse({ status: "OK", txId: "tx_1", balance: "1500.00000000" }).success).toBe(true);
    expect(aviatorOperatorLaunchResponseSchema.safeParse({
      launch: "0123456789abcdef0123456789abcdef",
      launchUrl: "https://game.example/play?launch=0123456789abcdef0123456789abcdef",
      expiresAt: "2026-11-25T10:15:00Z",
    }).success).toBe(true);
    expect(aviatorOperatorLaunchResponseSchema.safeParse({ launchUrl: "https://game.example/play", expiresAt: "2026-11-25T10:15:00Z" }).success).toBe(false);
    expect(aviatorOperatorLimitsSchema.safeParse({ playerId: UUID, maxBet: "500.00000000" }).success).toBe(true);
    expect(aviatorOperatorBlockSchema.safeParse({ playerId: UUID, reason: "SELF_EXCLUSION" }).success).toBe(true);
    expect(aviatorOperatorConfigSchema.safeParse({ operatorId: "op_123", currencies: ["INR"], limits: { minBet: "10.00000000", maxBet: "500.00000000", maxWin: "50000.00000000" }, rtp: "0.99", features: ["chat"] }).success).toBe(true);
    expect(aviatorOperatorRoundsQuerySchema.safeParse({ limit: 20 }).success).toBe(true);
    expect(aviatorOperatorRoundsQuerySchema.safeParse({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-02T05:30:00+05:30",
    }).success).toBe(true);
    expect(aviatorFairnessVerifyResponseSchema.safeParse({ seedHash: "abc", crashPoint: "3.12", algorithm: "hmac-sha256-v1" }).success).toBe(true);
  });

  it("only accepts calendar-real ISO instants for round range filters", () => {
    const rejected = [
      "2026-02-30T00:00:00.000Z",
      "2026-01-01",
      "2026-01-01T00:00:00",
      "2026-01-01T00:00:00+99:00",
      "0",
      "2026",
      "2026-01-01T00:00:00Z".repeat(10),
    ];
    for (const value of rejected) {
      expect(aviatorOperatorRoundsQuerySchema.safeParse({ from: value }).success, value).toBe(false);
      expect(aviatorOperatorRoundsQuerySchema.safeParse({ to: value }).success, value).toBe(false);
    }
    expect(aviatorOperatorRoundsQuerySchema.safeParse({
      from: "2026-01-02T00:00:00.000Z",
      to: "2026-01-01T00:00:00.000Z",
    }).success).toBe(false);
  });

  it("validates every documented server frame but never an unknown one", () => {
    const frames = [
      { t: "round_start", roundId: UUID, seedHash: "abc123", bettingEndsAt: 1764000005000 },
      { t: "betting_closed", roundId: UUID, flightStart: 1764000005000 },
      { t: "tick", roundId: UUID, mult: "2.37" },
      { t: "crash", roundId: UUID, mult: "3.12", seed: "a".repeat(64) },
      // The engine does not always publish a seed with the crash event; the
      // settled round REST view remains the authoritative source for verification.
      { t: "crash", roundId: UUID, mult: "3.12" },
      { t: "bet_ok", reqId: "c7a1", betId: UUID, panel: 1, amount: "100.00000000" },
      { t: "bet_err", reqId: "c7a1", code: "INSUFFICIENT_FUNDS", message: "Not enough balance" },
      { t: "cashout_ok", betId: UUID, mult: "1.94", payout: "194.00000000" },
      { t: "cashout_err", betId: UUID, code: "ROUND_CRASHED" },
      { t: "balance", amount: "1500.00000000", currency: "INR" },
      { t: "feed", list: [{ type: "bet", username: "player_1", amount: "100.00000000" }] },
      { t: "chat_msg", id: "m_1", user: "player_2", text: "nice flight", time: 1764000000000 },
      { t: "error", code: "UNAUTHORIZED", message: "Session expired" },
      { t: "pong", ts: 1764000000000, serverTime: 1764000000005 },
      { t: "ok", reqId: "c7a2", action: "cancel_bet" },
      { t: "auto_stopped", panel: 2, reason: "stop rule" },
    ];
    for (const frame of frames) {
      expect(aviatorServerFrameSchema.safeParse(frame).success, `frame ${frame.t}`).toBe(true);
    }
    expect(aviatorServerFrameSchema.safeParse({ t: "round:waiting" }).success).toBe(false);
  });

  it("maps engine phases and round-trips collection-bound cursors", () => {
    expect(aviatorStateFromPlatform(null)).toBe("WAITING");
    expect(aviatorStateFromPlatform("waiting")).toBe("BETTING");
    expect(aviatorStateFromPlatform("running")).toBe("FLYING");
    expect(aviatorStateFromPlatform("crashed")).toBe("CRASHED");
    expect(aviatorStateFromPlatform("settled")).toBe("SETTLING");

    const ordered = ["WAITING", "BETTING", "FLYING", "CRASHED", "SETTLING", "WAITING"] as const;
    for (let i = 1; i < ordered.length; i += 1) {
      expect(canAdvanceAviatorPhase(ordered[i - 1]!, ordered[i]!)).toBe(true);
      expect(() => assertAviatorPhaseTransition(ordered[i - 1]!, ordered[i]!)).not.toThrow();
    }
    // A round can never skip settlement: CRASHED -> WAITING would lose the audit event.
    expect(canAdvanceAviatorPhase("CRASHED", "WAITING")).toBe(false);
    expect(() => assertAviatorPhaseTransition("CRASHED", "WAITING")).toThrow(/illegal Aviator phase transition/);
    expect(canAdvanceAviatorPhase("BETTING", "SETTLING")).toBe(false);

    const payload = { v: 1 as const, kind: "bets" as const, id: UUID, createdAt: "2026-11-25T10:02:11.000Z" };
    const encoded = encodeAviatorCursor(payload);
    expect(aviatorCursorPayloadSchema.safeParse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))).success).toBe(true);
    expect(decodeAviatorCursor(encoded, "bets")).toEqual(payload);
    expect(decodeAviatorCursor(encoded, "rounds")).toBeNull();
    expect(decodeAviatorCursor("not-json", "bets")).toBeNull();

    const top = {
      v: 1 as const, kind: "top" as const, id: UUID,
      createdAt: "2026-11-25T10:02:11.000Z", multiplier: "3.12", payout: "31.20000000",
    };
    const topEncoded = encodeAviatorCursor(top);
    expect(decodeAviatorCursor(topEncoded, "top")).toEqual(top);
    expect(decodeAviatorCursor(topEncoded, "bets")).toBeNull();
  });

  it("verifies signed operator calls over exact bytes and rejects stale replays", () => {
    const now = 1764000000000;
    const timestamp = String(now);
    const rawBody = '{"txId":"tx_5521","amount":"100.00000000"}';
    const secret = "test-operator-secret";
    const signature = aviatorSignature(rawBody, timestamp, secret);
    expect(verifyAviatorSignature({ rawBody, timestamp, signature, secret, now })).toBe(true);
    expect(verifyAviatorSignature({ rawBody: `${rawBody} `, timestamp, signature, secret, now })).toBe(false);
    expect(verifyAviatorSignature({ rawBody, timestamp, signature, secret: "different", now })).toBe(false);
    expect(verifyAviatorSignature({ rawBody, timestamp, signature, secret, now: now + 6 * 60 * 1000 })).toBe(false);
    expect(verifyAviatorSignature({ rawBody, timestamp: "x", signature, secret, now })).toBe(false);
  });
});
