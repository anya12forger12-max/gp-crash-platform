import { createHmac } from "node:crypto";
import { z } from "zod";
import { ERROR_CODES } from "./errors.js";
import { idSchema, moneySchema, nonNegativeMoneySchema } from "./api.js";
import { safeEqualHex } from "./crypto.js";

/**
 * Reference Aviator protocol (prompt 1: API Design).
 *
 * The platform already has a colon-delimited Socket.IO contract in `ws.ts` for
 * the canonical player app and a translated dialect for the legacy client. This
 * module is the *original design's* compact `t`-typed envelope, expressed with
 * the same money/id rules as the rest of the platform. It is the executable
 * contract for `/v1/aviator/*` and for clients that opt into `?v=1` frames.
 *
 * Money stays an 8-decimal string (the platform rule); the prompt's two-decimal
 * examples are presentation only.
 */
export const AVIATOR_PROTOCOL_VERSION = 1;

export const aviatorReqIdSchema = z.string().min(1).max(128);
export const aviatorPanelSchema = z.union([z.literal(1), z.literal(2)]);
export const aviatorMultiplierSchema = z
  .string()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, "multiplier must have at most two decimals")
  .refine((v) => Number(v) >= 1, "multiplier must be at least 1.00");

/** Error codes from the reference prompt, mapped onto the platform's canonical set. */
export const AVIATOR_ERROR_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  NOT_IN_BETTING_PHASE: "NOT_IN_BETTING_PHASE",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  BET_LIMIT_EXCEEDED: "BET_LIMIT_EXCEEDED",
  DUPLICATE_REQUEST: "DUPLICATE_REQUEST",
  ROUND_CRASHED: "ROUND_CRASHED",
  PLAYER_BLOCKED: "PLAYER_BLOCKED",
  WALLET_UNAVAILABLE: "WALLET_UNAVAILABLE",
  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL: "INTERNAL",
} as const;
export type AviatorErrorCode = (typeof AVIATOR_ERROR_CODES)[keyof typeof AVIATOR_ERROR_CODES];

export const AVIATOR_ERROR_STATUS: Record<AviatorErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 422,
  NOT_IN_BETTING_PHASE: 409,
  INSUFFICIENT_FUNDS: 402,
  BET_LIMIT_EXCEEDED: 422,
  DUPLICATE_REQUEST: 200,
  ROUND_CRASHED: 409,
  PLAYER_BLOCKED: 403,
  WALLET_UNAVAILABLE: 503,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

/** One translation table: no route may invent a synonym for an existing platform code. */
export function platformErrorCode(code: AviatorErrorCode): string {
  switch (code) {
    case "UNAUTHORIZED": return ERROR_CODES.UNAUTHORIZED;
    case "FORBIDDEN": return ERROR_CODES.FORBIDDEN;
    case "VALIDATION_FAILED":
    case "BET_LIMIT_EXCEEDED": return ERROR_CODES.VALIDATION_ERROR;
    case "NOT_IN_BETTING_PHASE": return ERROR_CODES.BET_WINDOW_CLOSED;
    case "INSUFFICIENT_FUNDS": return ERROR_CODES.INSUFFICIENT_FUNDS;
    case "DUPLICATE_REQUEST": return ERROR_CODES.IDEMPOTENCY_CONFLICT;
    case "ROUND_CRASHED": return ERROR_CODES.ROUND_CRASHED;
    case "PLAYER_BLOCKED": return ERROR_CODES.ACCOUNT_SUSPENDED;
    case "WALLET_UNAVAILABLE": return ERROR_CODES.SERVICE_UNAVAILABLE;
    case "RATE_LIMITED": return ERROR_CODES.RATE_LIMITED;
    case "INTERNAL": return ERROR_CODES.INTERNAL_ERROR;
  }
}

// ---------- Socket messages ----------
export const aviatorEnvelopeSchema = z.object({
  t: z.string().min(1).max(64),
  reqId: aviatorReqIdSchema.optional(),
  v: z.literal(AVIATOR_PROTOCOL_VERSION).optional(),
});
export const aviatorClientMessageSchema = z.discriminatedUnion("t", [
  aviatorEnvelopeSchema.extend({
    t: z.literal("bet"),
    reqId: aviatorReqIdSchema,
    panel: aviatorPanelSchema,
    amount: moneySchema,
    autoCashout: aviatorMultiplierSchema.optional(),
  }),
  aviatorEnvelopeSchema.extend({ t: z.literal("cancel_bet"), reqId: aviatorReqIdSchema, betId: idSchema }),
  aviatorEnvelopeSchema.extend({ t: z.literal("cashout"), reqId: aviatorReqIdSchema, betId: idSchema }),
  aviatorEnvelopeSchema.extend({
    t: z.literal("auto_start"),
    reqId: aviatorReqIdSchema,
    panel: aviatorPanelSchema,
    amount: moneySchema,
    autoCashout: aviatorMultiplierSchema.optional(),
    rounds: z.number().int().min(1).max(1000),
    stopRules: z.object({
      balanceBelow: nonNegativeMoneySchema.optional(),
      singleWinAbove: moneySchema.optional(),
      totalLossLimit: moneySchema.optional(),
    }).default({}),
  }),
  aviatorEnvelopeSchema.extend({ t: z.literal("auto_stop"), reqId: aviatorReqIdSchema, panel: aviatorPanelSchema }),
  aviatorEnvelopeSchema.extend({ t: z.literal("chat"), reqId: aviatorReqIdSchema, text: z.string().min(1).max(280) }),
  aviatorEnvelopeSchema.extend({ t: z.literal("ping"), ts: z.number().int().nonnegative() }),
]);
export type AviatorClientMessage = z.infer<typeof aviatorClientMessageSchema>;

export const aviatorSnapshotSchema = z.object({
  t: z.literal("snapshot"),
  serverTime: z.number().int().nonnegative(),
  round: z.object({
    id: idSchema,
    state: z.enum(["WAITING", "BETTING", "FLYING", "CRASHED", "SETTLING"]),
    seedHash: z.string().min(1),
    bettingEndsAt: z.number().int().nonnegative().optional(),
    flightStart: z.number().int().nonnegative().optional(),
  }),
  balance: z.object({ amount: moneySchema, currency: z.string().min(3).max(10) }),
  myBets: z.array(z.object({
    betId: idSchema,
    panel: aviatorPanelSchema,
    amount: moneySchema,
    autoCashout: aviatorMultiplierSchema.nullable(),
    /** Reference vocabulary; never the internal `cashed_out`/`cancelled` names. */
    status: z.enum(["placed", "won", "lost", "void"]),
  })),
  history: z.array(aviatorMultiplierSchema),
  limits: z.object({ minBet: moneySchema, maxBet: moneySchema, maxWin: moneySchema }),
});
export type AviatorSnapshot = z.infer<typeof aviatorSnapshotSchema>;

// ---------- REST ----------
export const aviatorPaginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Opaque cursor; the platform uses an id, the reference prompt uses base64 JSON. */
  cursor: z.string().min(1).max(256).optional(),
});
export const aviatorFairnessVerifySchema = z.object({
  serverSeed: z.string().min(16).max(128),
  clientSeed: z.string().min(1).max(128),
  nonce: z.number().int().nonnegative().optional(),
});
export type AviatorFairnessVerify = z.infer<typeof aviatorFairnessVerifySchema>;

export interface AviatorRoundView {
  roundId: string;
  state: "WAITING" | "BETTING" | "FLYING" | "CRASHED" | "SETTLING";
  seedHash: string;
  bettingEndsAt?: number;
  flightStart?: number;
  /** Only present for settled rounds: never disclose an in-flight outcome. */
  crashPoint?: string;
  serverSeed?: string;
}

export interface AviatorBetView {
  betId: string;
  roundId: string;
  panel: 1 | 2;
  stake: string;
  autoCashout: string | null;
  cashedAt: string | null;
  payout: string;
  status: string;
  createdAt: string;
}

// ---------- Signed operator wallet surface ----------
export const aviatorWalletBodySchema = z.object({
  txId: z.string().min(4).max(128),
  playerId: idSchema,
  roundId: idSchema.optional(),
  betId: idSchema.optional(),
  amount: moneySchema,
  currency: z.string().min(3).max(10),
});
export const aviatorRollbackBodySchema = z.object({
  txId: z.string().min(4).max(128),
  originalTxId: z.string().min(4).max(128),
  reason: z.string().min(3).max(64),
});

export const aviatorOperatorLaunchSchema = z.object({
  operatorId: z.string().min(3).max(64),
  playerId: idSchema,
  currency: z.string().min(3).max(10),
  language: z.string().min(2).max(10),
  /** The reference prompt calls paid launches `real`; the platform is play-money only. */
  mode: z.enum(["demo", "real", "play"]).transform((mode) => (mode === "real" ? "play" as const : mode)),
  returnUrl: z.string().url().optional(),
});

// ---------- Phase mapping and server frames ----------
export const aviatorStateSchema = z.enum(["WAITING", "BETTING", "FLYING", "CRASHED", "SETTLING"]);
export type AviatorState = z.infer<typeof aviatorStateSchema>;

/**
 * Prompt 2's round lifecycle. A round always passes through SETTLING before the
 * engine returns to WAITING; skipping it would settle bets without the audit
 * event that records why the round ended.
 */
export const AVIATOR_PHASE_TRANSITIONS: Record<AviatorState, readonly AviatorState[]> = {
  WAITING: ["BETTING"],
  BETTING: ["FLYING"],
  FLYING: ["CRASHED"],
  CRASHED: ["SETTLING"],
  SETTLING: ["WAITING"],
};

export function canAdvanceAviatorPhase(from: AviatorState, to: AviatorState): boolean {
  return AVIATOR_PHASE_TRANSITIONS[from].includes(to);
}

export function assertAviatorPhaseTransition(from: AviatorState, to: AviatorState): void {
  if (!canAdvanceAviatorPhase(from, to)) {
    throw new Error(`illegal Aviator phase transition ${from} -> ${to}`);
  }
}

/**
 * The platform engine has four stored phases. Its `waiting` phase *is* the
 * betting window, so it is presented as `BETTING`; there is no separate idle
 * gap round, and `SETTLING` is the brief post-crash settlement step. Mapping in
 * one place keeps every Aviator frame consistent without renaming canonical
 * events.
 */
export function aviatorStateFromPlatform(status: string | null | undefined): AviatorState {
  switch (status) {
    case "waiting": return "BETTING";
    case "running": return "FLYING";
    case "crashed": return "CRASHED";
    case "settled": return "SETTLING";
    default: return "WAITING";
  }
}

export const aviatorFeedItemSchema = z.object({
  type: z.enum(["bet", "cashout"]),
  username: z.string().min(1).max(64),
  amount: moneySchema,
  multiplier: aviatorMultiplierSchema.optional(),
  payout: moneySchema.optional(),
  time: z.number().int().nonnegative().optional(),
});

/** Additive v1 ack for intents whose reference design has no dedicated ack frame. */
export const aviatorOkFrameSchema = z.object({
  t: z.literal("ok"),
  reqId: aviatorReqIdSchema,
  action: z.enum(["cancel_bet", "auto_start", "auto_stop", "chat"]),
  v: z.literal(AVIATOR_PROTOCOL_VERSION).optional(),
});

export const aviatorServerFrameSchema = z.discriminatedUnion("t", [
  aviatorSnapshotSchema,
  z.object({ t: z.literal("round_start"), roundId: idSchema, seedHash: z.string().min(1), bettingEndsAt: z.number().int().nonnegative(), state: z.literal("BETTING").optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("betting_closed"), roundId: idSchema, flightStart: z.number().int().nonnegative(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("tick"), roundId: idSchema, mult: aviatorMultiplierSchema, elapsedMs: z.number().int().nonnegative().optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("crash"), roundId: idSchema, mult: aviatorMultiplierSchema, seed: z.string().min(16).max(128).optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("bet_ok"), reqId: aviatorReqIdSchema, betId: idSchema, panel: aviatorPanelSchema, amount: moneySchema, balance: moneySchema.optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("bet_err"), reqId: aviatorReqIdSchema, code: z.string().min(1), message: z.string().min(1), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("cashout_ok"), betId: idSchema, mult: aviatorMultiplierSchema, payout: moneySchema, balance: moneySchema.optional(), reqId: aviatorReqIdSchema.optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("cashout_err"), betId: idSchema, code: z.string().min(1), message: z.string().optional(), reqId: aviatorReqIdSchema.optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("balance"), amount: moneySchema, currency: z.string().min(3).max(10), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("feed"), list: z.array(aviatorFeedItemSchema).max(100), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("chat_msg"), id: z.string().min(1).max(128), user: z.string().min(1).max(64), text: z.string().min(1).max(280), time: z.number().int().nonnegative(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("error"), code: z.string().min(1), message: z.string().min(1), requestId: z.string().optional(), retryAfter: z.number().int().nonnegative().optional(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  z.object({ t: z.literal("pong"), ts: z.number().int().nonnegative(), serverTime: z.number().int().nonnegative(), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  aviatorOkFrameSchema,
  z.object({ t: z.literal("auto_stopped"), panel: aviatorPanelSchema, reason: z.string().min(1).max(128), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
  // Prompt 3 §12: periodic session-time reminder. Server-only; never an intent.
  z.object({ t: z.literal("reality_check"), elapsedMs: z.number().int().nonnegative(), message: z.string().min(1).max(280), v: z.literal(AVIATOR_PROTOCOL_VERSION).optional() }),
]);
export type AviatorServerFrame = z.infer<typeof aviatorServerFrameSchema>;

// ---------- REST representations ----------
export const aviatorLimitsSchema = z.object({
  minBet: moneySchema,
  maxBet: moneySchema,
  maxWin: moneySchema,
});

export const aviatorMeSchema = z.object({
  playerId: idSchema,
  currency: z.string().min(3).max(10),
  balance: moneySchema,
  limits: aviatorLimitsSchema,
  settings: z.object({ sound: z.boolean(), language: z.string().min(2).max(10), theme: z.enum(["dark", "light"]) }),
});

export const aviatorRoundViewSchema = z.object({
  roundId: idSchema,
  state: aviatorStateSchema,
  seedHash: z.string().min(1),
  bettingEndsAt: z.number().int().nonnegative().optional(),
  flightStart: z.number().int().nonnegative().optional(),
  crashPoint: aviatorMultiplierSchema.optional(),
  serverSeed: z.string().min(16).max(128).optional(),
  createdAt: z.string().optional(),
});

export const aviatorBetViewSchema = z.object({
  betId: idSchema,
  roundId: idSchema,
  panel: aviatorPanelSchema,
  stake: moneySchema,
  autoCashout: aviatorMultiplierSchema.nullable(),
  cashedAt: aviatorMultiplierSchema.nullable(),
  payout: moneySchema,
  status: z.string().min(1).max(32),
  createdAt: z.string().min(1),
});

export const aviatorTopWinSchema = z.object({
  betId: idSchema,
  username: z.string().min(1).max(64),
  payout: moneySchema,
  multiplier: aviatorMultiplierSchema,
  createdAt: z.string().min(1),
});

export const aviatorRulesSchema = z.object({
  version: z.string().min(1).max(32),
  rtp: z.string().min(1).max(16),
  houseEdge: z.string().min(1).max(16),
  minBet: moneySchema,
  maxBet: moneySchema,
  maxWin: moneySchema,
  rules: z.array(z.string().min(1).max(500)).max(50),
});

export const aviatorSettingsSchema = z.object({
  sound: z.boolean(),
  language: z.string().min(2).max(10),
  theme: z.enum(["dark", "light"]),
});
export type AviatorSettings = z.infer<typeof aviatorSettingsSchema>;

export const aviatorFairnessVerifyResponseSchema = z.object({
  seedHash: z.string().min(1),
  crashPoint: aviatorMultiplierSchema,
  algorithm: z.literal("hmac-sha256-v1"),
});

/** Opaque, collection-bound cursor. New rows never shift a page. */
export const aviatorCursorPayloadSchema = z.object({
  v: z.literal(1),
  kind: z.enum(["rounds", "bets", "top"]),
  id: z.string().min(1).max(128),
  createdAt: z.string().min(1).max(64).optional(),
  /**
   * Top-wins cursors resume a ranking by multiplier and payout, not just time.
   * Optional so round/bet cursors and older tickets stay decodable.
   */
  multiplier: aviatorMultiplierSchema.optional(),
  payout: moneySchema.optional(),
});
export type AviatorCursorPayload = z.infer<typeof aviatorCursorPayloadSchema>;

export function encodeAviatorCursor(payload: AviatorCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeAviatorCursor(raw: string | undefined, kind: AviatorCursorPayload["kind"]): AviatorCursorPayload | null {
  if (!raw) return null;
  try {
    const parsed = aviatorCursorPayloadSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    return parsed.success && parsed.data.kind === kind ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---------- Operator integration and signed wallet surface ----------
export const aviatorOperatorLaunchResponseSchema = z.object({
  /** Opaque 32-hex Redis ticket. The URL carries the same value for simple redirects. */
  launch: z.string().regex(/^[0-9a-f]{32}$/),
  launchUrl: z.string().url(),
  expiresAt: z.string().min(1),
});

/**
 * A range bound must be an ISO-8601 instant with a timezone. `Date.parse` is
 * too permissive: it accepts date-only strings, impossible calendar dates and
 * out-of-range offsets that Postgres rejects as `timestamptz` input. Rejecting
 * them here keeps a malformed filter a 422 rather than an unhandled 500.
 */
export const aviatorTimestampSchema = z.iso.datetime({ offset: true }).max(64);

export const aviatorOperatorRoundsQuerySchema = aviatorPaginationSchema.extend({
  from: aviatorTimestampSchema.optional(),
  to: aviatorTimestampSchema.optional(),
}).refine((value) => {
  return !value.from || !value.to || Date.parse(value.from) <= Date.parse(value.to);
}, { message: "from/to must be ISO-8601 timestamps with from <= to" });

export const aviatorOperatorLimitsSchema = z.object({
  playerId: idSchema.optional(),
  currency: z.string().min(3).max(10).optional(),
  minBet: moneySchema.optional(),
  maxBet: moneySchema.optional(),
  maxWin: moneySchema.optional(),
  dailyLossLimit: moneySchema.optional(),
});

export const aviatorOperatorBlockSchema = z.object({
  playerId: idSchema,
  reason: z.string().min(3).max(128),
  selfExclusion: z.boolean().default(false),
  until: z.string().min(1).max(64).optional(),
});

export const aviatorOperatorConfigSchema = z.object({
  operatorId: z.string().min(3).max(64),
  currencies: z.array(z.string().min(3).max(10)).min(1).max(32),
  limits: aviatorLimitsSchema,
  rtp: z.string().min(1).max(16),
  features: z.array(z.string().min(1).max(48)).max(64),
});

export const aviatorOperatorFreebetSchema = z.object({
  playerId: idSchema,
  amount: moneySchema,
  currency: z.string().min(3).max(10),
  expiresAt: z.string().min(1).max(64),
  promoCode: z.string().min(3).max(64).optional(),
});

export const aviatorWalletBalanceRequestSchema = z.object({
  txId: z.string().min(4).max(128),
  playerId: idSchema,
  currency: z.string().min(3).max(10),
});

export const aviatorWalletResponseSchema = z.object({
  status: z.literal("OK"),
  txId: z.string().min(4).max(128),
  balance: moneySchema,
});

export const aviatorErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().optional(),
    details: z.unknown().optional(),
    platformCode: z.string().optional(),
  }),
});

/** HMAC covers the exact bytes of the body plus the timestamp, never a re-serialised object. */
export const AVIATOR_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

export function aviatorSignature(payload: string, timestamp: string, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`, "utf8").digest("hex");
}

export function verifyAviatorSignature(input: {
  rawBody: string;
  timestamp: string | undefined;
  signature: string | undefined;
  secret: string;
  now?: number;
}): boolean {
  const { rawBody, timestamp, signature, secret } = input;
  if (!timestamp || !signature || !/^\d{10,16}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const now = input.now ?? Date.now();
  const ts = Number(timestamp);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > AVIATOR_SIGNATURE_TOLERANCE_MS) return false;
  return safeEqualHex(aviatorSignature(rawBody, timestamp, secret), signature);
}
