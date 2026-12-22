import { checkMoney, describeMoneyProblem } from "./money-validation.js";
import { consentSchema } from "./legal.js";
import { z } from "zod";
import type { Money } from "./money.js";

// ---------- Common ----------
export const idSchema = z.string().uuid();
/**
 * Money ingress, and the single choke point every amount passes through.
 *
 * The previous regex accepted "0" and any number of digits, so a zero bet and a
 * 40-digit amount were both "valid" NUMERIC(20,8). The real rules now live in
 * `checkMoney` (finite, strictly positive, bounded, canonical 8dp) so the
 * validation is shared rather than reimplemented per schema.
 */
export const moneySchema = z
  .string()
  .superRefine((v, ctx) => {
    if (!checkMoney(v).ok) {
      ctx.addIssue({ code: "custom", message: describeMoneyProblem(checkMoney(v).problem) });
    }
  });

/** For the rare case a zero amount is meaningful (a recorded no-op adjustment). */
export const nonNegativeMoneySchema = z
  .string()
  .superRefine((v, ctx) => {
    if (!checkMoney(v, { allowZero: true }).ok) {
      ctx.addIssue({ code: "custom", message: describeMoneyProblem(checkMoney(v, { allowZero: true }).problem) });
    }
  });
/**
 * Continuation tokens are opaque to every caller. The wallet's ledger cursor is
 * a compound `createdAt|uuid` value; a bare-UUID schema rejects the rows the
 * service itself issued. Each service owns the encoding it validates.
 */
export const cursorSchema = z.string().min(1).max(256);
export const paginationQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// ---------- Auth ----------
export const registerBodySchema = z.object({
  username: z.string().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/, "alphanumeric + underscore only"),
  email: z.string().email().optional(),
  phone: z.string().min(7).max(20).optional(),
  password: z.string().min(8).max(128),
  deviceId: z.string().min(8).max(128),
  appVersion: z.string().min(1).max(32),
  referralCode: z.string().optional(),
  /**
   * Explicit 18+ declaration. Optional so older clients and existing tests keep
   * working; the web register screen requires the checkbox before submitting.
   * It is not identity evidence and never sets an attestation to `verified`.
   */
  ageConfirmed: z.literal(true).optional(),
  /**
   * Consent to the Terms and Privacy Policy. Optional in the transport shape
   * only so the auth service can answer a missing, declined or stale consent
   * with one clear CONSENT_REQUIRED code instead of a generic validation
   * error; the route refuses the registration without a current consent and
   * records the accepted versions.
   */
  consent: consentSchema.optional(),
});
export type RegisterBody = z.infer<typeof registerBodySchema>;

export const loginBodySchema = z.object({
  login: z.string().min(1),
  password: z.string().min(1),
  deviceId: z.string().min(8).max(128),
  appVersion: z.string().min(1).max(32),
  /** TOTP code for accounts with MFA enabled; required by the MFA challenge. */
  code: z.string().regex(/^\d{6}$/).optional(),
});
export type LoginBody = z.infer<typeof loginBodySchema>;

export const refreshBodySchema = z.object({ refreshToken: z.string().min(10) });
export type RefreshBody = z.infer<typeof refreshBodySchema>;

export const forgotPasswordBodySchema = z.object({ login: z.string().min(1) });
export const resetPasswordBodySchema = z.object({
  login: z.string().min(1),
  otp: z.string().regex(/^\d{6}$/),
  newPassword: z.string().min(8).max(128),
});
export const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

export interface UserPublic {
  id: string;
  username: string;
  email: string | null;
  phone: string | null;
  status: string;
  role: string;
  language: string;
  theme: string;
  avatarUrl: string | null;
  vipTier?: string | null;
  referralCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionInfo {
  id: string;
  deviceId: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

// ---------- Wallet ----------
export const walletDebitSchema = z.object({
  userId: idSchema,
  amount: moneySchema,
  type: z.enum(["bet", "withdrawal"]),
  referenceType: z.enum(["bet", "payment", "vip", "referral", "admin"]),
  // reference_id is a uuid column, so a non-uuid must never reach the driver:
  // it produced a 500 carrying "22P02 invalid input syntax for type uuid" back to
  // the caller. ULIDs are also legitimate here -- the platform mints them for
  // internal entities -- so the field accepts either rather than uuid alone.
  // A reference to another entity, and the platform mints those itself:
  // `deterministicUuid` (sha256, formatted 8-4-4-4-12) has arbitrary version
  // and variant nibbles, so `z.string().uuid()` -- which zod 4 enforces as
  // RFC 9562 -- refuses a reference the platform just created. ULIDs are
  // legitimate too, as the internal entities mint them.
  referenceId: z.union([
    z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
    z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i),
  ]).nullish(),
  idempotencyKey: z.string().min(8).max(128),
  /** sid of the login that requested the movement, for the session limit */
  sessionId: z.string().min(8).max(128).optional(),
});
export const walletCreditSchema = z.object({
  userId: idSchema,
  amount: moneySchema,
  type: z.enum(["payout", "deposit", "bet_refund", "rakeback", "referral_commission", "withdrawal_reversal", "adjustment"]),
  referenceType: z.enum(["bet", "payment", "vip", "referral", "admin"]),
  // reference_id is a uuid column, so a non-uuid must never reach the driver:
  // it produced a 500 carrying "22P02 invalid input syntax for type uuid" back to
  // the caller. ULIDs are also legitimate here -- the platform mints them for
  // internal entities -- so the field accepts either rather than uuid alone.
  // A reference to another entity, and the platform mints those itself:
  // `deterministicUuid` (sha256, formatted 8-4-4-4-12) has arbitrary version
  // and variant nibbles, so `z.string().uuid()` -- which zod 4 enforces as
  // RFC 9562 -- refuses a reference the platform just created. ULIDs are
  // legitimate too, as the internal entities mint them.
  referenceId: z.union([
    z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
    z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/i),
  ]).nullish(),
  idempotencyKey: z.string().min(8).max(128),
  /** sid of the login that requested the movement, for the session limit */
  sessionId: z.string().min(8).max(128).optional(),
});

// ---------- Game bets ----------
/**
 * The shape every money-moving bet or hand stake carries. One schema at this
 * choke point replaces the per-route "cast the body and hope" pattern: fields
 * are typed by kind, money crosses as a canonical string, and identifiers are
 * uuid-checked before they reach SQL.
 */
export const betPlacementBodySchema = z.object({
  userId: idSchema,
  amount: moneySchema,
  idempotencyKey: z.string().min(8).max(128),
});
export const instantBetBodySchema = betPlacementBodySchema.extend({
  /** The wager itself; its shape is owned by the engine that resolves it. */
  bet: z.unknown().optional(),
});
/** The canonical client's dual-panel selector: front or secondary stake. */
export const betPanelSchema = z.enum(["f", "s"]);
export const crashBetBodySchema = betPlacementBodySchema.extend({
  roundId: idSchema,
  autoCashout: moneySchema.optional(),
  /**
   * Persisted with the bet so a reconnect/history read reports the panel the
   * player actually used. Omitting it is a legacy/front-panel bet.
   */
  panel: betPanelSchema.optional(),
});
export const blackjackHandBodySchema = betPlacementBodySchema;
export const pokerSeatBodySchema = z.object({ userId: idSchema });
export const pokerActBodySchema = z.object({
  userId: idSchema,
  action: z.enum(["fold", "post"]),
});
export type BetPlacementBody = z.infer<typeof betPlacementBodySchema>;
export type InstantBetBody = z.infer<typeof instantBetBodySchema>;
export type CrashBetBody = z.infer<typeof crashBetBodySchema>;
export type BlackjackHandBody = z.infer<typeof blackjackHandBodySchema>;
export type PokerSeatBody = z.infer<typeof pokerSeatBodySchema>;
export type PokerActBody = z.infer<typeof pokerActBodySchema>;

export interface LedgerEntry {
  id: string;
  type: string;
  amount: Money;
  balanceAfter: Money;
  referenceType: string | null;
  referenceId: string | null;
  createdAt: string;
}

export interface WalletState {
  balance: Money;
  currency: string;
}

// ---------- Game ----------
export interface GameInfo {
  id: number;
  code: string;
  name: string;
  enabled: boolean;
}

export interface RoundState {
  roundId: string;
  game: string;
  status: "waiting" | "running" | "crashed" | "settled";
  roundNumber: number;
  serverSeedHash?: string;
  startsAt?: string;
  startedAt?: string;
  crashPoint?: Money;
}

export interface CrashPointEvent {
  roundId: string;
  multiplier: Money;
  elapsedMs: number;
}

export const clientSeedSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9]+$/);

export interface FairnessSeeds {
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
}

export interface FairnessVerifyResult {
  roundId: string;
  game: string;
  serverSeed: string | null;
  clientSeed: string;
  nonce: number;
  /** Null until the server seed has been revealed: an unrevealed outcome is a sure-win oracle. */
  crashPoint: Money | null;
  verifiedAt: string;
}

// ---------- History ----------
export type BetStatus = "placed" | "cashed_out" | "lost" | "cancelled";

export interface BetHistoryEntry {
  betId: string;
  roundId: string;
  game: string;
  username: string;
  amount: Money;
  multiplier: Money | null;
  payout: Money;
  status: Exclude<BetStatus, "placed">;
  placedAt: string;
  settledAt: string | null;
  seeds?: { clientSeed: string; nonce: number; serverSeedHash: string } | null;
}

/**
 * A *feed* of individual settled wins, as the legacy Aviator Top tab had.
 * This is deliberately distinct from the aggregated `/v1/leaderboard`: that
 * ranks players by total payout, while this answers "who won the most on one
 * bet in this period". Window names match the legacy day/month/year tabs and
 * are rolling windows (1/30/365 whole UTC days ending tomorrow 00:00),
 * not calendar months or years. Only crash bets feed this panel.
 */
export const topWinsPeriodSchema = z.enum(["day", "month", "year"]);
export type TopWinsPeriod = z.infer<typeof topWinsPeriodSchema>;

/** `?limit=` is documented as a closed integer range; refuse anything else. */
export const topWinsLimitSchema = z.coerce.number().int().min(1).max(100).default(50);
export type TopWinsLimit = z.infer<typeof topWinsLimitSchema>;

export interface TopWinEntry {
  /** Already masked by the service; no raw username or user id crosses the wire. */
  username: string;
  amount: Money;
  multiplier: Money;
  /** Gross payout, matching the legacy `betAmount * cashoutAt` figure. */
  win: Money;
  settledAt: string;
}

export interface TopWinsResponse {
  period: TopWinsPeriod;
  from: string;
  to: string;
  entries: TopWinEntry[];
}

// ---------- Vip ----------
export interface VipTier {
  id: number;
  name: string;
  level: number;
  minWager: Money;
  rakebackPercent: string;
  loyaltyCoinRate: string;
}

export interface VipStatus {
  currentTier: VipTier;
  nextTier: VipTier | null;
  totalWagered: Money;
  rakebackAccrued: Money;
  loyaltyCoins: Money;
  progressPercent: number;
}

// ---------- Referral ----------
export interface ReferralCodeInfo {
  code: string;
  link: string;
}

export interface ReferralStats {
  referredByLevel: Record<number, number>;
  totalCommission: Money;
  pendingCommission: Money;
}

export interface ReferralCommissionRow {
  id: string;
  referredUsername: string | null;
  betAmount: Money;
  amount: Money;
  tierLevel: number;
  credited: boolean;
  createdAt: string;
}
