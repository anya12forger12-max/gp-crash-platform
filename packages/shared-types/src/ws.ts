import type { Money } from "./money.js";

/** Client -> Server WebSocket events (docs/specs/04_REALTIME_EVENTS.md). */
export interface ClientToServerEvents {
  "bet:place": (payload: BetPlacePayload, ack: Ack) => void;
  "bet:cashout": (payload: BetCashoutPayload, ack: Ack) => void;
  "bet:cancel": (payload: BetCancelPayload, ack: Ack) => void;
  "chat:send": (payload: ChatSendPayload, ack: Ack) => void;
  "time:ping": (payload: { clientTime: number }, ack: Ack) => void;
}

/** Server -> Client WebSocket events. */
export interface ServerToClientEvents {
  /** Sent the instant a socket joins the game room, before any round event. */
  "connection:ready": (payload: ConnectionReadyPayload) => void;
  "round:waiting": (payload: RoundWaitingPayload) => void;
  "round:start": (payload: RoundStartPayload) => void;
  "round:tick": (payload: RoundTickPayload) => void;
  "round:crash": (payload: RoundCrashPayload) => void;
  "round:snapshot": (payload: RoundSnapshotPayload) => void;
  "time:sync": (payload: TimeSyncPayload) => void;
  "bet:accepted": (payload: BetAcceptedPayload) => void;
  "bet:rejected": (payload: BetRejectedPayload) => void;
  "bet:cashed_out": (payload: BetCashedOutPayload) => void;
  "wallet:update": (payload: WalletUpdatePayload) => void;
  "feed:all_bets": (payload: FeedBetRow) => void;
  "feed:live_wins": (payload: FeedWinRow) => void;
  "feed:snapshot": (payload: FeedSnapshotPayload) => void;
  "chat:message": (payload: ChatMessagePayload) => void;
  "chat:snapshot": (payload: ChatSnapshotPayload) => void;
  "server:ping": (payload: ServerPingPayload) => void;
  "server:reconnect": (payload: Record<string, never>) => void;
  "session:revoked": (payload: Record<string, never>) => void;
  error: (payload: { code: string; message: string }) => void;
}

// ---------- Payload types ----------
export type Ack = (res: { ok: true; data?: unknown } | { ok: false; error: { code: string; message: string } }) => void;

/** The backfill attached to the realtime service's `connection:ready` frame. */
export interface ConnectionReadyPayload {
  userId: string;
  heartbeatMs: number;
  feed: Array<FeedBetRow & { game: string; at: number }>;
}

export interface ServerPingPayload {
  at: number;
}

export interface BetPlacePayload {
  roundId: string;
  amount: Money;
  autoCashout?: Money;
  idempotencyKey: string;
}

export interface BetCashoutPayload {
  betId: string;
}

export interface BetCancelPayload {
  betId: string;
}

export interface ChatSendPayload {
  message: string;
}

export interface RoundWaitingPayload {
  roundId: string;
  serverSeedHash: string;
  startsAt: string;
}

export interface RoundStartPayload {
  roundId: string;
  startedAt: string;
}

export interface RoundTickPayload {
  roundId: string;
  multiplier: Money;
  elapsedMs: number;
}

export interface RoundCrashPayload {
  roundId: string;
  crashPoint: Money;
  /** Revealed only after the round has crashed; never published while betting is open. */
  serverSeed?: string;
  clientSeed?: string;
  nonce?: number;
}

export interface MyBetSnapshot {
  betId: string;
  roundId?: string;
  amount: Money;
  autoCashout: Money | null;
  status: string;
  clientSeed: string;
  nonce: number;
  payout?: Money;
}

export interface RecentRoundSnapshot {
  roundId: string;
  status: string;
  /** Masked for non-terminal rounds exactly like the public history endpoint. */
  crashPoint?: Money;
  serverSeedHash?: string;
  endedAt?: string;
}

/**
 * Authoritative state sent on every connect/reconnect.
 *
 * `roundId: null` means the game service has no live round yet. The payload never
 * carries a raw server seed or crypto address: it is a read model for rendering,
 * not a settlement input.
 */
export interface RoundSnapshotPayload {
  roundId: string | null;
  status: "idle" | "waiting" | "running" | "crashed" | "settled";
  serverSeedHash?: string;
  startsAt?: string;
  startedAt?: string;
  multiplier?: Money;
  crashPoint?: Money;
  balance?: Money;
  myBets: MyBetSnapshot[];
  recentHistory: RecentRoundSnapshot[];
  limits: {
    minBet: Money;
    maxBet: Money;
    maxPayout: Money;
    autoCashoutMin: Money;
    autoCashoutMax: Money;
  };
}

export interface TimeSyncPayload {
  serverTime: number;
}

export interface BetAcceptedPayload {
  betId: string;
  amount: Money;
  balance: Money;
}

export interface BetRejectedPayload {
  reason: string;
  code?: string;
}

export interface BetCashedOutPayload {
  betId: string;
  multiplier: Money;
  payout: Money;
  balance: Money;
}

export interface WalletUpdatePayload {
  balance: Money;
}

export interface FeedBetRow {
  username: string;
  amount: Money;
  multiplier?: Money;
  payout?: Money;
  roundId?: string;
}

export interface FeedWinRow {
  username: string;
  game: string;
  payout: Money;
  multiplier: Money;
}

export interface FeedSnapshotPayload {
  allBets: FeedBetRow[];
  liveWins: FeedWinRow[];
}

export interface ChatMessagePayload {
  username: string;
  message: string;
  ts: string;
}

export interface ChatSnapshotPayload {
  messages: ChatMessagePayload[];
}