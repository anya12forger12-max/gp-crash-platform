/* Mirror of the backend wire protocol (backend/src/types.ts + ws.ts). */

export type Money = string;
export type AviatorState = "WAITING" | "BETTING" | "FLYING" | "CRASHED" | "SETTLING";
export type BetPanel = 1 | 2;

export interface SnapshotFrame {
  t: "snapshot";
  serverTime: number;
  /** Server-derived identity (authoritative when an idToken was presented). */
  playerId?: string;
  operatorId?: string;
  round: {
    id: string;
    state: AviatorState;
    seedHash: string;
    nextSeedHash?: string;
    bettingEndsAt?: number;
    flightStart?: number;
    clientSeed?: string;
    nonce?: number;
    crashMult?: Money | null;
    revealedSeed?: string | null;
  };
  balance: { amount: Money; currency: string };
  myBets: Array<{
    betId: string;
    panel: BetPanel;
    amount: Money;
    autoCashout?: Money | null;
    status: string;
    cashedMult?: Money | null;
    payout?: Money;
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
  notifications?: NotificationItem[];
  unreadNotifications?: number;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  read?: boolean;
  time: number;
}

export interface NotificationFrame {
  t: "notification";
  id: string;
  kind: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  time: number;
}

export interface RoundStartFrame {
  t: "round_start";
  roundId: string;
  seedHash: string;
  nextSeedHash?: string;
  bettingEndsAt: number;
  bettingWindowMs?: number;
  clientSeed?: string;
  nonce?: number;
  state?: AviatorState;
}

export interface BettingClosedFrame {
  t: "betting_closed";
  roundId: string;
  flightStart: number;
}

export interface TickFrame {
  t: "tick";
  roundId: string;
  mult: Money;
  elapsedMs: number;
}

export interface CrashFrame {
  t: "crash";
  roundId: string;
  mult: Money;
  seed?: string;
  clientSeed?: string;
  nonce?: number;
}

export interface BetOkFrame {
  t: "bet_ok";
  reqId: string;
  betId: string;
  panel: BetPanel;
  amount: Money;
  balance?: Money;
}

export interface BetErrFrame {
  t: "bet_err";
  reqId: string;
  code: string;
  message: string;
}

export interface CashoutOkFrame {
  t: "cashout_ok";
  betId: string;
  mult: Money;
  payout: Money;
  balance?: Money;
  reqId?: string;
  panel?: BetPanel;
  amount?: Money;
}

export interface CashoutErrFrame {
  t: "cashout_err";
  betId: string;
  code: string;
  message?: string;
  reqId?: string;
}

export interface BalanceFrame {
  t: "balance";
  amount: Money;
  currency: string;
}

export interface FeedItem {
  type: "bet" | "cashout";
  username: string;
  amount: Money;
  multiplier?: Money;
  payout?: Money;
  time?: number;
}

export interface FeedFrame {
  t: "feed";
  list: FeedItem[];
}

export interface ChatMsgFrame {
  t: "chat_msg";
  id: string;
  user: string;
  text: string;
  time: number;
}

export interface AutoStoppedFrame {
  t: "auto_stopped";
  panel: BetPanel;
  reason: string;
}

export interface OkFrame {
  t: "ok";
  reqId: string;
  action: "cancel_bet" | "auto_start" | "auto_stop" | string;
  panel?: BetPanel;
  betId?: string;
}

export interface ErrorFrame {
  t: "error";
  code: string;
  message: string;
  requestId?: string;
}

export interface RealityCheckFrame {
  t: "reality_check";
  elapsedMs: number;
  message: string;
}

export interface PongFrame {
  t: "pong";
  ts: number;
  serverTime: number;
}

export type ServerFrame =
  | SnapshotFrame
  | RoundStartFrame
  | BettingClosedFrame
  | TickFrame
  | CrashFrame
  | BetOkFrame
  | BetErrFrame
  | CashoutOkFrame
  | CashoutErrFrame
  | BalanceFrame
  | FeedFrame
  | ChatMsgFrame
  | ErrorFrame
  | RealityCheckFrame
  | PongFrame
  | AutoStoppedFrame
  | NotificationFrame
  | OkFrame;
