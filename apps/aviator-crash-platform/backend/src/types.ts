import { z } from "zod";

/* ========================================================================
   Shared types for the Aviator-style crash game platform.
   These mirror the contracts from the reference PDFs (API Design,
   Database Design, Feature Backend Design, Reference Architecture).
   ======================================================================== */

/* ---------- Money ---------- */

export type Money = string; // decimal string, never JS float

export const moneySchema = z.string().regex(/^\d+(\.\d{1,8})?$/, "invalid money amount");
export type MoneyInput = z.infer<typeof moneySchema>;

/* ---------- Identifiers ---------- */

export const idSchema = z.string().uuid();
export type GameId = string;
export type RoundId = string;
export type BetId = string;
export type PlayerId = string;
export type OperatorId = string;
export type TxId = string;

/* ---------- Round lifecycle (prompt 2: Reference Architecture) ---------- */

export type AviatorState = "WAITING" | "BETTING" | "FLYING" | "CRASHED" | "SETTLING";

export const AVIATOR_PHASE_TRANSITIONS: Record<AviatorState, AviatorState[]> = {
  WAITING: ["BETTING"],
  BETTING: ["FLYING"],
  FLYING: ["CRASHED"],
  CRASHED: ["SETTLING"],
  SETTLING: ["WAITING"],
};

export function canAdvancePhase(from: AviatorState, to: AviatorState): boolean {
  return AVIATOR_PHASE_TRANSITIONS[from].includes(to);
}

export interface RoundRow {
  id: RoundId;
  operator_id: OperatorId;
  room_id: string;
  state: AviatorState;
  seed_hash: string;
  /** Commitment to the NEXT round's server seed (pre-committed at start). */
  next_seed_hash?: string;
  server_seed?: string;        // revealed only after crash
  client_seed?: string;
  nonce: number;
  crash_mult?: Money;          // set when round ends
  house_edge: string;
  betting_ends_at?: string;
  flight_start?: string;
  crashed_at?: string;
  settled_at?: string;
  created_at: string;
}

export interface NewRoundInput {
  operatorId: OperatorId;
  roomId: string;
  serverSeed: string;
  clientSeed: string;
  nonce: number;
  houseEdge: string;
}

/* ---------- Bets ---------- */

export type BetPanel = 1 | 2;
export type BetStatus = "placed" | "won" | "lost" | "void" | "pending";

export interface BetRow {
  id: BetId;
  round_id: RoundId;
  operator_id: OperatorId;
  player_id: PlayerId;
  panel: BetPanel;
  req_id: string;              // client idempotency key
  stake: Money;
  currency: string;
  auto_cashout?: Money;
  cashed_mult?: Money;
  payout: Money;
  status: BetStatus;
  is_demo: boolean;
  placed_at: string;
  settled_at?: string;
}

export interface NewBetInput {
  roundId: RoundId;
  playerId: PlayerId;
  operatorId: OperatorId;
  panel: BetPanel;
  reqId: string;
  stake: Money;
  currency: string;
  autoCashout?: Money;
  isDemo?: boolean;
}

/* ---------- Ledger (source of truth for money) ---------- */

export type LedgerKind = "debit" | "credit" | "rollback";
export type LedgerStatus = "pending" | "confirmed" | "failed";

export interface LedgerEntry {
  id: string;
  tx_id: TxId;
  bet_id?: BetId;
  operator_id: OperatorId;
  player_id: PlayerId;
  kind: LedgerKind;
  amount: Money;
  currency: string;
  status: LedgerStatus;
  attempts: number;
  operator_ref?: string;
  related_tx_id?: TxId;
  balance_after?: Money;
  created_at: string;
  confirmed_at?: string;
}

/* ---------- Auto bet sessions ---------- */

export interface AutoSessionRow {
  id: string;
  operator_id: OperatorId;
  player_id: PlayerId;
  room_id?: string | null;
  panel: BetPanel;
  stake: Money;
  auto_cashout?: Money;
  rounds_left: number;
  stop_rules: string; // JSON
  status: "active" | "stopped" | "finished";
  started_at: string;
}

/* ---------- Chat ---------- */

export interface ChatMessage {
  id: string;
  room_id: string;
  player_id: PlayerId;
  username: string;
  body: string;
  status: "visible" | "removed";
  created_at: string;
}

/* ---------- WebSocket frames (prompt 1: API Design) ---------- */

export interface ServerFrame {
  t: string;
  [key: string]: unknown;
}

export interface RoundStartFrame extends ServerFrame {
  t: "round_start";
  roundId: RoundId;
  seedHash: string;
  bettingEndsAt: number;
  bettingWindowMs?: number;
  clientSeed?: string;
  nonce?: number;
}

export interface TickFrame extends ServerFrame {
  t: "tick";
  roundId: RoundId;
  mult: Money;
  elapsedMs: number;
}

export interface CrashFrame extends ServerFrame {
  t: "crash";
  roundId: RoundId;
  mult: Money;
  seed?: string;
  clientSeed?: string;
  nonce?: number;
}

export interface BetOkFrame extends ServerFrame {
  t: "bet_ok";
  reqId: string;
  betId: BetId;
  panel: BetPanel;
  amount: Money;
  balance?: Money;
}

export interface CashoutOkFrame extends ServerFrame {
  t: "cashout_ok";
  betId: BetId;
  mult: Money;
  payout: Money;
  reqId?: string;
}

export interface SnapshotFrame extends ServerFrame {
  t: "snapshot";
  serverTime: number;
  round: {
    id: RoundId;
    state: AviatorState;
    seedHash: string;
    bettingEndsAt?: number;
    flightStart?: number;
    clientSeed?: string;
    nonce?: number;
    crashMult?: Money | null;
    revealedSeed?: string | null;
  };
  balance: { amount: Money; currency: string };
  myBets: Array<{
    betId: BetId;
    panel: BetPanel;
    amount: Money;
    autoCashout?: Money | null;
    status: string;
  }>;
  history: Money[];
  limits: {
    minBet: Money;
    maxBet: Money;
    maxWin: Money;
    houseEdge?: string;
    crashMax?: number;
    bettingWindowMs?: number;
  };
  chat?: Array<{ id: string; user: string; text: string; time: number }>;
}

/* ---------- Provably fair ---------- */

export interface CrashPointResult {
  crashPoint: Money;
  seedHash: string;
  serverSeed?: string;
  algorithm: string;
}

export interface FairnessVerifyInput {
  serverSeed: string;
  clientSeed: string;
  nonce?: number;
  crashMax?: number;
}

/* ---------- Operator wallet (provider calls operator) ---------- */

export interface WalletDebitRequest {
  txId: TxId;
  playerId: PlayerId;
  roundId?: RoundId;
  betId?: BetId;
  amount: Money;
  currency: string;
}

export interface WalletResponse {
  status: "OK";
  txId: TxId;
  balance: Money;
}

/* ---------- Error codes (prompt 1) ---------- */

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

export interface AviatorError {
  code: AviatorErrorCode;
  message: string;
  requestId?: string;
}

export const AVIATOR_ERROR_STATUS: Record<AviatorErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 422,
  NOT_IN_BETTING_PHASE: 409,
  INSUFFICIENT_FUNDS: 422,
  BET_LIMIT_EXCEEDED: 422,
  DUPLICATE_REQUEST: 200,
  ROUND_CRASHED: 409,
  PLAYER_BLOCKED: 403,
  WALLET_UNAVAILABLE: 503,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

/* ---------- Config ---------- */

export interface GameConfig {
  houseEdge: string;        // default "0.01" (1%)
  minBet: Money;
  maxBet: Money;
  maxWin: Money;
  bettingWindowMs: number;
  pauseBetweenRoundsMs: number;
  tickIntervalMs: number;   // server tick rate (~5-10 per second)
  crashMax: number;         // sanity cap
  demoMode: boolean;
}

export const DEFAULT_CONFIG: GameConfig = {
  houseEdge: "0.01",
  minBet: "1.00",
  maxBet: "5000.00",
  maxWin: "100000.00",
  bettingWindowMs: 5000,
  pauseBetweenRoundsMs: 3000,
  tickIntervalMs: 100,
  crashMax: 10000,
  demoMode: false,
};
