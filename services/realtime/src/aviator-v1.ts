import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import type { z } from "zod";
import type { Socket } from "socket.io";
import { checkResponsibleGaming } from "@gp/config";
import {
  AVIATOR_ERROR_CODES,
  AVIATOR_PROTOCOL_VERSION,
  ERROR_CODES,
  aviatorClientMessageSchema,
  aviatorServerFrameSchema,
  aviatorStateFromPlatform,
  platformErrorCode,
  type AviatorClientMessage,
  type AviatorErrorCode,
  type AviatorSnapshot,
} from "@gp/shared-types";

import type { SocketIdentity } from "./auth.js";
import type { RealtimeEnv } from "./env.js";
import { isValidAmount, isValidBetId, type BetPlaceResult, type GameClient } from "./game-client.js";

/**
 * Opt-in `?v=1` compact Aviator frame dialect (prompt 1).
 *
 * This is a strict *adapter*: it is attached only to sockets that opt in, never
 * to the canonical colon-separated clients or to the `aviator=1` legacy client.
 * It has a different event name (`frame`), different request names (`bet`,
 * `cashout`, …) and its own rooms, so no byte of either existing dialect can
 * change. It also holds no money: bets and cash-outs go through the very same
 * `GameClient` and responsible-gaming check the canonical socket uses.
 */

/** One Socket.IO event carries every compact frame; `payload.t` selects the type. */
export const AVIATOR_V1_FRAME_EVENT = "frame";
/** V1 sockets join this instead of `game:crash`, so canonical broadcasts never reach them. */
export const AVIATOR_V1_ROOM = "aviator:v1";

const ZERO_UUID = "00000000-0000-4000-8000-000000000000";
const ZERO_MONEY = "0.00000000";
const REPLAY_MAX = 200;
const QUEUE_MAX = 100;
const CHAT_MAX = 100;

type V1Frame = z.infer<typeof aviatorServerFrameSchema> & {
  /** Not in the frame schema: additive diagnostic detail for reference error codes. */
  details?: { platformCode: string; [key: string]: unknown };
};

type Logger = {
  info: (o: unknown, m?: string) => void;
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
  debug: (o: unknown, m?: string) => void;
};

interface MyBet {
  betId: string;
  roundId: string;
  panel: 1 | 2;
  amount: string;
  autoCashout: string | null;
  status: ReferenceBetStatus;
}

interface AutoSession {
  id: string;
  userId: string;
  panel: 1 | 2;
  amount: string;
  autoCashout: string | null;
  roundsLeft: number;
  stopRules: {
    balanceBelow?: string;
    singleWinAbove?: string;
    totalLossLimit?: string;
  };
  status: "active" | "stopped";
  roundId: string | null;
  betId: string | null;
  /** Decimal string: stakes minus payouts. Compared with totalLossLimit. */
  netLoss: string;
}

interface RoundState {
  roundId: string;
  status: string;
  seedHash: string;
  bettingEndsAt?: number;
  flightStart?: number;
}

interface SocketState {
  socket: Socket;
  identity: SocketIdentity;
  /** Frames are held until this socket's first (complete) snapshot is out. */
  ready: boolean;
  queue: V1Frame[];
  /** First response per client reqId, bounded and per socket. */
  cache: Map<string, V1Frame>;
  /** A second request with the same reqId waits for the first instead of spending money twice. */
  pending: Map<string, Promise<void>>;
  /** Server clock at connect, the basis for reality-check session timers. */
  connectedAt: number;
  /** Last accepted chat frame, for the reference 1-2s per-player cadence. */
  lastChatAt?: number;
}

export interface AviatorV1Options {
  env: RealtimeEnv;
  game: GameClient;
  now?: () => number;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  checkResponsibleGaming?: typeof checkResponsibleGaming;
}

export interface AviatorV1Adapter {
  attach(socket: Socket, identity: SocketIdentity): void;
  onRoundWaiting(payload: Record<string, unknown>): void;
  onRoundStarted(payload: Record<string, unknown>): void;
  onTick(payload: Record<string, unknown>): void;
  onCrash(payload: Record<string, unknown>): void;
  onBetPlaced(payload: Record<string, unknown>): void;
  onBetSettled(payload: Record<string, unknown>): void;
  onWalletUpdated(payload: Record<string, unknown>): void;
  disconnectUser(userId: string): void;
}

/** The legacy marker wins when both query flags are present: its dialect is untouched. */
export function isAviatorV1Handshake(socket: Socket): boolean {
  const v: unknown = socket.handshake.query?.v;
  const optedIn = v === String(AVIATOR_PROTOCOL_VERSION) || v === AVIATOR_PROTOCOL_VERSION;
  return optedIn && socket.handshake.query?.aviator !== "1";
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** Same public pseudonym as the canonical feed: never put an account id on the wire. */
function displayName(userId: string): string {
  return `player_${createHash("sha256").update(userId).digest("hex").slice(0, 16)}`;
}

/** Reference bet states, shared by the snapshot and every settlement fold. */
type ReferenceBetStatus = "placed" | "won" | "lost" | "void";

function referenceBetStatus(status: string): ReferenceBetStatus {
  switch (status) {
    case "cashed_out":
    case "won":
      return "won";
    case "cancelled":
    case "void":
      return "void";
    case "crashed":
    case "lost":
      return "lost";
    default:
      return "placed";
  }
}

/** Game publishes canonical f/s; older event producers used the reference 1|2. */
function wirePanel(value: unknown): 1 | 2 {
  return value === 2 || value === "s" ? 2 : 1;
}

/** Decimal, never a JS float, and never more precision than the wire allows. */
function money8(value: unknown, fallback = ZERO_MONEY): string {
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  try {
    const d = new Decimal(value);
    if (!d.isFinite() || d.isNegative()) return fallback;
    return d.toFixed(8);
  } catch {
    return fallback;
  }
}

/** Display multipliers are rounded down: never tell the client it won more than it did. */
function mult2(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "1.00";
  try {
    const d = new Decimal(value);
    if (!d.isFinite() || d.lt(1)) return "1.00";
    return d.toDecimalPlaces(2, Decimal.ROUND_DOWN).toFixed(2);
  } catch {
    return "1.00";
  }
}

function epochMs(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** One translation from platform codes to the reference prompt's code vocabulary. */
function aviatorCode(raw: unknown): AviatorErrorCode {
  if (typeof raw !== "string") return AVIATOR_ERROR_CODES.INTERNAL;
  const known = Object.values(AVIATOR_ERROR_CODES) as string[];
  if (known.includes(raw)) return raw as AviatorErrorCode;
  switch (raw) {
    case ERROR_CODES.VALIDATION_ERROR:
      return AVIATOR_ERROR_CODES.VALIDATION_FAILED;
    case ERROR_CODES.BET_LIMIT:
      return AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED;
    case ERROR_CODES.BET_WINDOW_CLOSED:
      return AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE;
    case ERROR_CODES.INSUFFICIENT_FUNDS:
      return AVIATOR_ERROR_CODES.INSUFFICIENT_FUNDS;
    case ERROR_CODES.SERVICE_UNAVAILABLE:
    case "RG_UNAVAILABLE":
      return AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE;
    case ERROR_CODES.RATE_LIMITED:
      return AVIATOR_ERROR_CODES.RATE_LIMITED;
    case ERROR_CODES.ACCOUNT_SUSPENDED:
    case "SELF_EXCLUDED":
    case "BLOCKED":
    case "OPERATOR_BLOCKED":
    case "COOLING_OFF":
    case "AGE_UNVERIFIED":
    case "DEPOSIT_LIMIT_REACHED":
    case "DEPOSIT_LIMIT_EXCEEDED":
    case "LOSS_LIMIT_REACHED":
    case "SESSION_LIMIT_REACHED":
      return AVIATOR_ERROR_CODES.PLAYER_BLOCKED;
    case ERROR_CODES.UNAUTHORIZED:
      return AVIATOR_ERROR_CODES.UNAUTHORIZED;
    case ERROR_CODES.ROUND_CRASHED:
      return AVIATOR_ERROR_CODES.ROUND_CRASHED;
    case ERROR_CODES.IDEMPOTENCY_CONFLICT:
      return AVIATOR_ERROR_CODES.DUPLICATE_REQUEST;
    case ERROR_CODES.INTERNAL_ERROR:
    default:
      return AVIATOR_ERROR_CODES.INTERNAL;
  }
}

function detailsFor(code: AviatorErrorCode, extra: Record<string, unknown> = {}): V1Frame["details"] {
  return { platformCode: platformErrorCode(code), ...extra };
}

/** A dependency may hang; a socket must still get its snapshot well inside 3s. */
function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

export function createAviatorV1(opts: AviatorV1Options): AviatorV1Adapter {
  const { env, game } = opts;
  const now = opts.now ?? (() => Date.now());
  const log = opts.logger ?? console;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const checkRg = opts.checkResponsibleGaming ?? checkResponsibleGaming;
  const currency = env.AVIATOR_CURRENCY ?? "INR";
  // Moderation is a product policy, so the terms and mute list come from env.
  // A refusal here only drops a chat frame; it never reaches a bet or a wallet.
  const blockedChatWords = env.AVIATOR_CHAT_BLOCKED_WORDS.split(",")
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
  const mutedChatUsers = new Set(env.AVIATOR_CHAT_MUTED_USERS.split(",")
    .map((user) => user.trim())
    .filter(Boolean));

  const states = new Map<string, SocketState>();
  const balances = new Map<string, string>();
  const myBets = new Map<string, Map<string, MyBet>>();
  const history: string[] = [];
  const chat: Array<{ id: string; user: string; text: string; time: number }> = [];
  const settledBets = new Set<string>();
  const announcedBets = new Set<string>();
  /** Server-owned auto-bet sessions, keyed by player and panel. Never client-driven after start. */
  const autoSessions = new Map<string, AutoSession>();
  let round: RoundState | null = null;
  let roundVersion = 0;
  /** A slow connect read must never overwrite a fresher round delivered on the bus. */
  function updateRound(next: RoundState | null): void {
    round = next;
    roundVersion += 1;
  }

  const userRoom = (userId: string) => `aviator:v1:user:${userId}`;
  const autoKey = (userId: string, panel: 1 | 2): string => `${userId}:${panel}`;

  function deliver(state: SocketState, frame: V1Frame): void {
    if (state.ready) {
      state.socket.emit(AVIATOR_V1_FRAME_EVENT, frame);
      return;
    }
    // The snapshot must be the first frame this socket ever sees.
    if (state.queue.length < QUEUE_MAX) state.queue.push(frame);
  }

  function broadcast(frame: V1Frame): void {
    for (const state of states.values()) deliver(state, frame);
  }

  function toUser(userId: string, frame: V1Frame): void {
    for (const state of states.values()) if (state.identity.userId === userId) deliver(state, frame);
  }

  function rememberKey(keys: Set<string>, key: string): boolean {
    if (keys.has(key)) return false;
    keys.add(key);
    if (keys.size > REPLAY_MAX) {
      const oldest = keys.values().next().value;
      if (typeof oldest === "string") keys.delete(oldest);
    }
    return true;
  }

  function replay(state: SocketState, reqId: string | undefined): boolean {
    if (!reqId) return false;
    const cached = state.cache.get(reqId);
    if (!cached) return false;
    deliver(state, cached);
    return true;
  }

  function respond(state: SocketState, reqId: string | undefined, frame: V1Frame): void {
    if (reqId) {
      state.cache.set(reqId, frame);
      if (state.cache.size > REPLAY_MAX) {
        const oldest = state.cache.keys().next().value;
        if (typeof oldest === "string") state.cache.delete(oldest);
      }
    }
    deliver(state, frame);
  }

  /**
   * Double taps can arrive while the first call is still in flight, before any
   * frame is cached. The second request waits for that first response and then
   * replays it; it never reaches the game service.
   */
  function oncePerReqId(state: SocketState, reqId: string, work: () => Promise<void>): void {
    const running = state.pending.get(reqId);
    if (running) {
      void running.then(() => replay(state, reqId));
      return;
    }
    const task = (async () => {
      try {
        await work();
      } catch (err) {
        log.error({ err }, "aviator v1 request failed");
        errorFrame(state, reqId, "error", AVIATOR_ERROR_CODES.INTERNAL, "request failed");
      }
    })().finally(() => { state.pending.delete(reqId); });
    state.pending.set(reqId, task);
  }

  function errorFrame(
    state: SocketState,
    reqId: string | undefined,
    kind: "bet_err" | "cashout_err" | "error",
    rawCode: unknown,
    message: string,
    betId?: string,
    options: { retryAfter?: number } = {},
  ): void {
    const code = aviatorCode(rawCode);
    const details = detailsFor(code);
    const retryAfter = options.retryAfter === undefined ? {} : { retryAfter: Math.max(0, Math.ceil(options.retryAfter)) };
    if (kind === "bet_err" && reqId) {
      respond(state, reqId, { t: "bet_err", reqId, code, message, details });
    } else if (kind === "cashout_err" && betId) {
      respond(state, reqId, { t: "cashout_err", betId, code, message, reqId, details });
    } else {
      const frame: V1Frame = { t: "error", code, message, requestId: reqId, details, ...retryAfter };
      if (reqId) respond(state, reqId, frame);
      else deliver(state, frame);
    }
  }

  /** Per-socket intent budget: the v1 handlers sit outside the canonical one. */
  const budgets = new Map<string, { count: number; start: number }>();
  function withinBudget(state: SocketState): boolean {
    const at = now();
    let budget = budgets.get(state.socket.id);
    if (!budget || at - budget.start >= env.SOCKET_EVENTS_WINDOW_MS) {
      budget = { count: 0, start: at };
    }
    budget.count += 1;
    budgets.set(state.socket.id, budget);
    if (budget.count <= env.SOCKET_MAX_EVENTS_PER_WINDOW) return true;
    const retryAfterMs = Math.max(0, env.SOCKET_EVENTS_WINDOW_MS - (at - budget.start));
    errorFrame(
      state,
      undefined,
      "error",
      AVIATOR_ERROR_CODES.RATE_LIMITED,
      "too many requests on this connection",
      undefined,
      { retryAfter: retryAfterMs / 1000 },
    );
    return false;
  }

  function cancelBet(state: SocketState, msg: Extract<AviatorClientMessage, { t: "cancel_bet" }>): void {
    oncePerReqId(state, msg.reqId, async () => {
      try {
        const result = await game.cancelBet({ betId: msg.betId, userId: state.identity.userId });
        if (!result.ok) {
          errorFrame(state, msg.reqId, "error", result.code, result.reason ?? "could not cancel bet", msg.betId);
          return;
        }
        respond(state, msg.reqId, { t: "ok", reqId: msg.reqId, action: "cancel_bet" });
        if (result.balance) balanceFrame(state.identity.userId, result.balance);
        const own = myBets.get(state.identity.userId);
        const bet = own?.get(msg.betId);
        if (bet) own!.set(msg.betId, { ...bet, status: "void" });
      } catch (err) {
        log.error({ err, userId: state.identity.userId }, "aviator v1 cancel failed");
        errorFrame(state, msg.reqId, "error", AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE, "could not cancel bet", msg.betId);
      }
    });
  }

  function balanceFrame(userId: string, amount: string): void {
    balances.set(userId, amount);
    toUser(userId, { t: "balance", amount, currency });
  }

  // ---------- server-owned auto bets (prompt 2 §5) ----------

  function stopAuto(userId: string, panel: 1 | 2, reason: string): void {
    const key = autoKey(userId, panel);
    const session = autoSessions.get(key);
    if (!session || session.status !== "active") return;
    session.status = "stopped";
    session.roundId = null;
    session.betId = null;
    autoSessions.delete(key);
    toUser(userId, { t: "auto_stopped", panel, reason });
  }

  function stopAllAuto(userId: string, reason: string): void {
    for (const panel of [1, 2] as const) stopAuto(userId, panel, reason);
  }

  function guardAutoBalance(session: AutoSession, balance: string): boolean {
    const floor = session.stopRules.balanceBelow;
    if (floor && new Decimal(money8(balance)).lt(floor)) {
      stopAuto(session.userId, session.panel, "BALANCE_BELOW");
      return false;
    }
    return true;
  }

  function startAuto(state: SocketState, msg: Extract<AviatorClientMessage, { t: "auto_start" }>): void {
    if (!isValidAmount(msg.amount, env.MAX_BET_AMOUNT) ||
        (msg.autoCashout !== undefined && new Decimal(money8(msg.autoCashout)).lte(1))) {
      errorFrame(state, msg.reqId, "error", AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid auto-bet settings");
      return;
    }
    // One session per panel: a second start replaces the first rather than
    // creating two independent stake streams for the same player.
    stopAuto(state.identity.userId, msg.panel, "REPLACED");
    const id = `auto:${createHash("sha256")
      .update(`${state.identity.userId}:${msg.panel}:${msg.reqId}`)
      .digest("hex")
      .slice(0, 16)}`;
    const session: AutoSession = {
      id,
      userId: state.identity.userId,
      panel: msg.panel,
      amount: msg.amount,
      autoCashout: msg.autoCashout ? money8(msg.autoCashout) : null,
      roundsLeft: msg.rounds,
      stopRules: msg.stopRules,
      status: "active",
      roundId: null,
      betId: null,
      netLoss: "0.00000000",
    };
    autoSessions.set(autoKey(session.userId, session.panel), session);
    respond(state, msg.reqId, { t: "ok", reqId: msg.reqId, action: "auto_start" });
  }

  async function placeAutoBet(session: AutoSession, roundId: string): Promise<void> {
    const reqId = `${session.id}:${roundId}`;
    const outcome = await executeBet({
      userId: session.userId,
      panel: session.panel,
      amount: session.amount,
      autoCashout: session.autoCashout ?? undefined,
      reqId,
    });
    if (!outcome.ok) {
      // A blocked player or a breached limit must not keep retrying silently
      // on every subsequent round.
      stopAuto(session.userId, session.panel, outcome.code);
      return;
    }
    session.betId = outcome.result.betId;
    session.netLoss = new Decimal(session.netLoss).plus(session.amount).toFixed(8);
    session.roundsLeft -= 1;
    toUser(session.userId, betOkFrame(
      reqId,
      outcome.result.betId,
      session.panel,
      session.amount,
      outcome.result.balance,
    ));
    if (outcome.result.balance) {
      balanceFrame(session.userId, outcome.result.balance);
      guardAutoBalance(session, outcome.result.balance);
    }
    if (session.roundsLeft <= 0) stopAuto(session.userId, session.panel, "ROUNDS_COMPLETED");
  }

  /** Called once per new BETTING phase, sequentially so panel limits stay exact. */
  async function runAutoBets(roundId: string): Promise<void> {
    for (const session of [...autoSessions.values()]) {
      if (session.status !== "active" || session.roundId === roundId) continue;
      if (session.roundsLeft <= 0) {
        stopAuto(session.userId, session.panel, "ROUNDS_COMPLETED");
        continue;
      }
      session.roundId = roundId;
      await placeAutoBet(session, roundId);
    }
  }

  function noteAutoSettlement(payload: Record<string, unknown>): void {
    const userId = String(payload.userId ?? "");
    const betId = String(payload.betId ?? "");
    for (const session of autoSessions.values()) {
      if (session.status !== "active" || session.userId !== userId || session.betId !== betId) continue;
      const payout = money8(payload.payout);
      session.netLoss = new Decimal(session.netLoss).minus(payout).toFixed(8);
      const win = session.stopRules.singleWinAbove;
      const loss = session.stopRules.totalLossLimit;
      if (win && new Decimal(payout).gt(win)) stopAuto(userId, session.panel, "SINGLE_WIN_ABOVE");
      else if (loss && new Decimal(session.netLoss).gte(loss)) stopAuto(userId, session.panel, "TOTAL_LOSS_LIMIT");
      else if (typeof payload.balance === "string") guardAutoBalance(session, payload.balance);
    }
  }

  /** Batched live feed: a busy room cannot flood every socket with one event per bet. */
  interface FeedItem {
    type: "bet" | "cashout";
    username: string;
    amount: string;
    multiplier?: string;
    payout?: string;
    time?: number;
  }
  const FEED_BATCH_MS = 50;
  const FEED_BATCH_MAX = 50;
  const feedQueue: FeedItem[] = [];
  let feedTimer: ReturnType<typeof setTimeout> | null = null;

  function flushFeed(): void {
    if (feedTimer !== null) {
      clearTimeout(feedTimer);
      feedTimer = null;
    }
    if (feedQueue.length === 0) return;
    const list = feedQueue.splice(0, FEED_BATCH_MAX);
    broadcast({ t: "feed", list });
    if (feedQueue.length > 0) flushFeed();
  }

  function feedFrame(type: "bet" | "cashout", p: Record<string, unknown>): void {
    const item: FeedItem = {
      type,
      username: displayName(String(p.userId ?? "unknown")),
      amount: money8(p.amount, ZERO_MONEY),
      ...(p.multiplier != null ? { multiplier: mult2(p.multiplier) } : {}),
      ...(p.payout != null ? { payout: money8(p.payout, ZERO_MONEY) } : {}),
      time: now(),
    };
    feedQueue.push(item);
    if (feedQueue.length >= FEED_BATCH_MAX) {
      flushFeed();
      return;
    }
    if (feedTimer === null) {
      const timer = setTimeout(flushFeed, FEED_BATCH_MS);
      timer.unref?.();
      feedTimer = timer;
    }
  }

  function myBetRows(userId: string): MyBet[] {
    return [...(myBets.get(userId)?.values() ?? [])].slice(-50);
  }

  function snapshot(userId: string): AviatorSnapshot {
    return {
      t: "snapshot",
      serverTime: now(),
      round: {
        id: round?.roundId ?? ZERO_UUID,
        state: aviatorStateFromPlatform(round?.status),
        seedHash: round?.seedHash || "pending",
        ...(round?.bettingEndsAt !== undefined ? { bettingEndsAt: round.bettingEndsAt } : {}),
        ...(round?.flightStart !== undefined ? { flightStart: round.flightStart } : {}),
        // No `crashPoint` and no `serverSeed`: an in-flight outcome is never disclosed.
      },
      balance: { amount: balances.get(userId) ?? ZERO_MONEY, currency },
      myBets: myBetRows(userId),
      history: [...history],
      limits: {
        minBet: money8(env.AVIATOR_MIN_BET),
        maxBet: money8(env.AVIATOR_MAX_BET),
        maxWin: money8(env.MAX_BET_AMOUNT),
      },
    };
  }

  async function readBalance(userId: string): Promise<string | null> {
    try {
      const res = await withTimeout(
        fetchImpl(`${env.WALLET_URL}/internal/wallet/balances/${encodeURIComponent(userId)}`, {
          headers: { "x-service-token": env.SERVICE_TOKEN },
          signal: AbortSignal.timeout(1500),
        }),
        1800,
        null,
      );
      if (!res?.ok) return null;
      const body = (await withTimeout(res.json(), 500, null)) as { data?: { balance?: unknown } } | null;
      const value = body?.data?.balance;
      return typeof value === "string" ? money8(value) : null;
    } catch {
      return null;
    }
  }

  async function readRound(): Promise<RoundState | null> {
    try {
      if (!game.getCurrentRound) return null;
      const value = await withTimeout(game.getCurrentRound(), 1200, null);
      if (!value?.roundId) return null;
      // Game publishes the commitment for the live round. Reuse an event-derived
      // hash only when it belongs to that exact round: a previous round's hash
      // must never be presented as the current commitment on reconnect.
      const eventHash = round?.roundId === value.roundId && round.seedHash !== "pending"
        ? round.seedHash
        : undefined;
      return {
        roundId: value.roundId,
        status: value.status,
        seedHash: value.serverSeedHash || eventHash || "pending",
        bettingEndsAt: epochMs(value.startsAt),
        flightStart: epochMs(value.startedAt),
      };
    } catch {
      return null;
    }
  }

  /** Snapshot first, with authoritative reads bounded; queued frames follow in order. */
  async function initialize(state: SocketState): Promise<void> {
    const versionAtStart = roundVersion;
    const [amount, current] = await Promise.all([
      readBalance(state.identity.userId),
      readRound(),
    ]);
    if (current) updateRound(current);
    // With no current round and no bus event during the reads, this is a real
    // gap: the reference contract exposes WAITING, not the last seen round.
    else if (roundVersion === versionAtStart) updateRound(null);
    if (amount) balances.set(state.identity.userId, amount);
    else log.debug({ userId: state.identity.userId }, "aviator v1: wallet balance unavailable, using zero");

    state.socket.emit(AVIATOR_V1_FRAME_EVENT, snapshot(state.identity.userId));
    state.ready = true;
    for (const frame of state.queue.splice(0)) state.socket.emit(AVIATOR_V1_FRAME_EVENT, frame);
  }

  type BetSuccess = Extract<BetPlaceResult, { ok: true }>;
  type BetOutcome = { ok: true; result: BetSuccess } | { ok: false; code: string; message: string };
  const betFailure = (code: string, message: string): BetOutcome => ({ ok: false, code, message });

  /** Combined stake is per player per round, not per panel (prompt 2 §6). */
  function stakedThisRound(userId: string, roundId: string): Decimal {
    let total = new Decimal(0);
    for (const bet of myBets.get(userId)?.values() ?? []) {
      if (bet.roundId === roundId && bet.status !== "void") {
        total = total.plus(bet.amount);
      }
    }
    return total;
  }

  /**
   * Serialise check-plus-debit for one player in one round. The cap used to be
   * evaluated in process-local memory before an async GameClient call, so two
   * concurrent intents with different reqIds both saw the pre-bet total and
   * both debited. `myBets` is this process's authority for the cap, so the
   * queue that guards it must live in the same process.
   */
  const betLocks = new Map<string, Promise<unknown>>();
  function withBetLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = betLocks.get(key) ?? Promise.resolve();
    const result = previous.then(fn, fn);
    const tail = result.then(() => undefined, () => undefined);
    betLocks.set(key, tail);
    void tail.then(() => {
      if (betLocks.get(key) === tail) betLocks.delete(key);
    });
    return result;
  }

  /**
   * The single money path shared by direct `bet` intents and server-owned auto
   * bets. Both go through the same responsible-gaming check, phase check and
   * GameClient call; only the caller decides which socket receives the reply.
   */
  async function executeBet(input: {
    userId: string;
    panel: 1 | 2;
    amount: string;
    autoCashout?: string;
    reqId: string;
  }): Promise<BetOutcome> {
    if (!isValidAmount(input.amount, env.MAX_BET_AMOUNT)) {
      return betFailure(AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid bet amount");
    }
    if (input.autoCashout && new Decimal(money8(input.autoCashout)).lte(1)) {
      return betFailure(AVIATOR_ERROR_CODES.VALIDATION_FAILED, "autoCashout must be above 1");
    }
    // Same control, same route and same fail-closed decision as the canonical bet path.
    const verdict = await checkRg({
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId: input.userId,
      method: "POST",
      path: "/v1/games/instant/bets",
    });
    if (!verdict.allowed) {
      return betFailure(verdict.code ?? AVIATOR_ERROR_CODES.PLAYER_BLOCKED, verdict.message ?? "bet refused");
    }

    const currentRound = await readRound();
    if (currentRound) round = currentRound;
    if (!round || aviatorStateFromPlatform(round.status) !== "BETTING") {
      return betFailure(AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE, "betting is closed");
    }
    const limit = money8(env.AVIATOR_MAX_BET);
    const roundId = round.roundId;
    // The cap check and the debit must be one critical section per player/round;
    // otherwise two concurrent intents both observe the pre-bet total.
    return withBetLock(`${input.userId}:${roundId}`, async () => {
      if (stakedThisRound(input.userId, roundId).plus(input.amount).gt(limit)) {
        return betFailure(AVIATOR_ERROR_CODES.BET_LIMIT_EXCEEDED, "combined stake exceeds the per-round limit");
      }

      try {
        // No second money path: the canonical GameClient / wallet flow is reused.
        const result = await game.placeBet({
          userId: input.userId,
          roundId,
          amount: input.amount,
          autoCashout: input.autoCashout ? money8(input.autoCashout) : undefined,
          // Persist the reference 1|2 panel as the canonical f|s selector.
          panel: input.panel === 2 ? "s" : "f",
          // The stable reqId is the idempotency key: a direct retry and an auto
          // retry for the same round cannot produce a second debit.
          idempotencyKey: `aviator-v1:${input.reqId}`,
        });
        if (!result.ok) return betFailure(result.code ?? AVIATOR_ERROR_CODES.INTERNAL, result.reason);

        const own = myBets.get(input.userId) ?? new Map<string, MyBet>();
        own.set(result.betId, {
          betId: result.betId,
          roundId,
          panel: input.panel,
          amount: input.amount,
          autoCashout: input.autoCashout ? money8(input.autoCashout) : null,
          status: "placed",
        });
        myBets.set(input.userId, own);
        announceKey(result.betId);
        return { ok: true, result };
      } catch (err) {
        log.error({ err, userId: input.userId }, "aviator v1 bet failed");
        return betFailure(AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE, "could not place bet");
      }
    });
  }

  function betOkFrame(
    reqId: string,
    betId: string,
    panel: 1 | 2,
    amount: string,
    balance?: string,
  ): V1Frame {
    return {
      t: "bet_ok",
      reqId,
      betId,
      panel,
      amount,
      ...(balance ? { balance } : {}),
    };
  }

  async function placeBet(state: SocketState, msg: Extract<AviatorClientMessage, { t: "bet" }>): Promise<void> {
    const outcome = await executeBet({
      userId: state.identity.userId,
      panel: msg.panel,
      amount: msg.amount,
      autoCashout: msg.autoCashout,
      reqId: msg.reqId,
    });
    if (!outcome.ok) {
      errorFrame(state, msg.reqId, "bet_err", outcome.code, outcome.message);
      return;
    }
    respond(state, msg.reqId, betOkFrame(msg.reqId, outcome.result.betId, msg.panel, msg.amount, outcome.result.balance));
    if (outcome.result.balance) balanceFrame(state.identity.userId, outcome.result.balance);
  }

  async function cashout(state: SocketState, msg: Extract<AviatorClientMessage, { t: "cashout" }>): Promise<void> {
    if (!isValidBetId(msg.betId)) {
      errorFrame(state, msg.reqId, "cashout_err", ERROR_CODES.VALIDATION_ERROR, "invalid betId", msg.betId);
      return;
    }
    try {
      // Same GameClient call as `bet:cashout`, including its replay protection.
      const result = await game.cashoutBet({ betId: msg.betId, userId: state.identity.userId });
      if (!result.ok) {
        errorFrame(state, msg.reqId, "cashout_err", result.code, result.reason, msg.betId);
        return;
      }
      /**
       * `result.multiplier` is what the server paid. The last displayed tick is
       * deliberately not consulted here: a cash-out ordered before the crash can
       * settle below the tick the client saw a few milliseconds earlier.
       */
      const mult = mult2(result.multiplier);
      const frame: V1Frame = {
        t: "cashout_ok",
        betId: msg.betId,
        mult,
        payout: money8(result.amount),
        reqId: msg.reqId,
        ...(result.balance ? { balance: result.balance } : {}),
      };
      rememberKey(settledBets, msg.betId);
      respond(state, msg.reqId, frame);
      if (result.balance) balanceFrame(state.identity.userId, result.balance);
      const own = myBets.get(state.identity.userId);
      const bet = own?.get(msg.betId);
      if (bet) own!.set(msg.betId, { ...bet, status: "won" });
    } catch (err) {
      log.error({ err, userId: state.identity.userId }, "aviator v1 cashout failed");
      errorFrame(state, msg.reqId, "cashout_err", AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE, "could not cash out", msg.betId);
    }
  }

  function announceKey(betId: string): boolean {
    return rememberKey(announcedBets, betId);
  }

  function attach(socket: Socket, identity: SocketIdentity): void {
    const state: SocketState = {
      socket,
      identity,
      ready: false,
      queue: [],
      cache: new Map<string, V1Frame>(),
      pending: new Map<string, Promise<void>>(),
      connectedAt: now(),
    };
    states.set(socket.id, state);
    socket.data.aviatorV1 = true;
    void socket.join(AVIATOR_V1_ROOM);
    void socket.join(userRoom(identity.userId));

    const reject = (kind: "bet_err" | "cashout_err" | "error", reqId: string | undefined, message: string) =>
      errorFrame(state, reqId, kind, AVIATOR_ERROR_CODES.VALIDATION_FAILED, message);

    socket.on("bet", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "bet") {
        reject("bet_err", asRecord(raw).reqId as string | undefined, "invalid bet message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      oncePerReqId(state, msg.reqId, () => placeBet(state, msg));
    });

    socket.on("cashout", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "cashout") {
        reject("cashout_err", asRecord(raw).reqId as string | undefined, "invalid cashout message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      oncePerReqId(state, msg.reqId, () => cashout(state, msg));
    });

    socket.on("cancel_bet", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "cancel_bet") {
        reject("error", asRecord(raw).reqId as string | undefined, "invalid cancel_bet message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      cancelBet(state, msg);
    });

    socket.on("auto_start", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "auto_start") {
        reject("error", asRecord(raw).reqId as string | undefined, "invalid auto_start message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      startAuto(state, msg);
    });

    socket.on("auto_stop", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "auto_stop") {
        reject("error", asRecord(raw).reqId as string | undefined, "invalid auto_stop message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      stopAuto(state.identity.userId, msg.panel, "CLIENT_STOP");
      respond(state, msg.reqId, { t: "ok", reqId: msg.reqId, action: "auto_stop" });
    });

    socket.on("chat", (raw: unknown) => {
      if (!withinBudget(state)) return;
      const parsed = aviatorClientMessageSchema.safeParse(raw);
      if (!parsed.success || parsed.data.t !== "chat") {
        reject("error", asRecord(raw).reqId as string | undefined, "invalid chat message");
        return;
      }
      const msg = parsed.data;
      if (replay(state, msg.reqId)) return;
      if (mutedChatUsers.has(state.identity.userId)) {
        errorFrame(state, msg.reqId, "error", AVIATOR_ERROR_CODES.FORBIDDEN, "chat is muted for this player");
        return;
      }
      const at = now();
      if (state.lastChatAt !== undefined && at - state.lastChatAt < env.AVIATOR_CHAT_MIN_INTERVAL_MS) {
        const retryAfterMs = Math.max(0, env.AVIATOR_CHAT_MIN_INTERVAL_MS - (at - state.lastChatAt));
        errorFrame(state, msg.reqId, "error", AVIATOR_ERROR_CODES.RATE_LIMITED, "chat message too soon", undefined, { retryAfter: retryAfterMs / 1000 });
        return;
      }
      if (blockedChatWords.some((word) => msg.text.toLowerCase().includes(word))) {
        errorFrame(state, msg.reqId, "error", AVIATOR_ERROR_CODES.VALIDATION_FAILED, "message contains blocked content");
        return;
      }
      state.lastChatAt = at;
      const entry = {
        id: `chat:${at}:${socket.id}`,
        user: displayName(identity.userId),
        text: msg.text,
        time: now(),
      };
      chat.push(entry);
      if (chat.length > CHAT_MAX) chat.splice(0, chat.length - CHAT_MAX);
      broadcast({ t: "chat_msg", ...entry });
      respond(state, msg.reqId, { t: "ok", reqId: msg.reqId, action: "chat" });
    });

    socket.on("ping", (raw: unknown) => {
      const ts = asRecord(raw).ts;
      deliver(state, {
        t: "pong",
        ts: typeof ts === "number" && Number.isSafeInteger(ts) && ts >= 0 ? ts : now(),
        serverTime: now(),
      });
    });

    // Prompt 3 §12: a server-owned session timer, independent of client ping.
    // It is advisory only -- it never gates betting or touches money.
    const realityCheck = setInterval(() => {
      const elapsedMs = now() - state.connectedAt;
      deliver(state, {
        t: "reality_check",
        elapsedMs,
        message: "You have been playing for a while. Take a break if you want to.",
      });
    }, env.AVIATOR_REALITY_CHECK_MS);
    realityCheck.unref?.();

    socket.once("disconnect", () => {
      clearInterval(realityCheck);
      states.delete(socket.id);
      budgets.delete(socket.id);
      // Prompt 2 §5: an auto-bet session stops on disconnect. Waiting for the
      // socket to come back would place an unattended stake on the next round.
      if (![...states.values()].some((s) => s.identity.userId === identity.userId)) {
        stopAllAuto(identity.userId, "DISCONNECTED");
      }
    });
    void initialize(state);
  }

  return {
    attach,

    onRoundWaiting(payload) {
      const roundId = String(payload.roundId ?? "");
      if (!roundId) return;
      const startsAt = epochMs(payload.startsAt);
      const bettingEndsAt = startsAt ?? now();
      updateRound({
        roundId,
        status: "waiting",
        seedHash: String(payload.serverSeedHash ?? payload.seedHash ?? "pending"),
        bettingEndsAt,
      });
      // No crashPoint here: the outcome is unknown during the betting window.
      broadcast({
        t: "round_start",
        roundId,
        seedHash: String(payload.serverSeedHash ?? payload.seedHash ?? "pending"),
        bettingEndsAt,
        state: "BETTING",
      });
      // Auto sessions use the same bet path a player would; they are armed at
      // the start of BETTING so a late event bus delivery cannot bet mid-flight.
      void runAutoBets(roundId).catch((err) => log.error({ err, roundId }, "aviator v1 auto bets failed"));
    },

    onRoundStarted(payload) {
      const roundId = String(payload.roundId ?? round?.roundId ?? "");
      if (!roundId) return;
      const startedAt = epochMs(payload.startedAt);
      updateRound({
        roundId,
        status: "running",
        seedHash: round?.seedHash ?? "pending",
        ...(round?.bettingEndsAt !== undefined ? { bettingEndsAt: round.bettingEndsAt } : {}),
        ...(startedAt !== undefined ? { flightStart: startedAt } : {}),
      });
      // `round.waiting` already announced BETTING. Repeating it here would
      // reopen the betting window after the engine has started flight; the
      // flight-start signal for v1 is `betting_closed` alone.
      // `betting_closed` is only meaningful when the engine supplied a flight start.
      if (startedAt !== undefined) broadcast({ t: "betting_closed", roundId, flightStart: startedAt });
    },

    onTick(payload) {
      const roundId = String(payload.roundId ?? round?.roundId ?? "");
      if (!roundId || payload.multiplier == null) return;
      const frame: V1Frame = { t: "tick", roundId, mult: mult2(payload.multiplier) };
      if (typeof payload.elapsedMs === "number" && payload.elapsedMs >= 0) {
        frame.elapsedMs = Math.floor(payload.elapsedMs);
      }
      broadcast(frame);
    },

    onCrash(payload) {
      const roundId = String(payload.roundId ?? round?.roundId ?? "");
      if (!roundId) return;
      const mult = mult2(payload.crashPoint);
      history.push(mult);
      const cap = env.AVIATOR_HISTORY_MAX;
      while (history.length > cap) history.shift();
      updateRound({ roundId, status: "crashed", seedHash: round?.seedHash ?? "pending" });
      const seed = payload.serverSeed ?? payload.seed;
      // A crash frame is still sent when the engine event did not publish a
      // seed. The wire contract makes `seed` optional here; the settled round
      // REST view remains the authoritative place to verify the published seed.
      broadcast({
        t: "crash",
        roundId,
        mult,
        ...(typeof seed === "string" && seed.length > 0 ? { seed } : {}),
      } as V1Frame);
      for (const [, own] of myBets) {
        for (const bet of own.values()) if (bet.status === "placed") own.set(bet.betId, { ...bet, status: "lost" });
      }
    },

    onBetPlaced(payload) {
      const userId = String(payload.userId ?? "");
      const betId = String(payload.betId ?? "");
      if (!betId) return;
      if (userId) {
        const own = myBets.get(userId) ?? new Map<string, MyBet>();
        if (!own.has(betId)) {
          own.set(betId, {
            betId,
            roundId: String(payload.roundId ?? round?.roundId ?? ""),
            panel: wirePanel(payload.panel),
            amount: money8(payload.amount, ZERO_MONEY),
            autoCashout: typeof payload.autoCashout === "string" ? mult2(payload.autoCashout) : null,
            status: "placed",
          });
          myBets.set(userId, own);
        }
        const reqId = typeof payload.reqId === "string" ? payload.reqId : `bet:${betId}`;
        if (announceKey(betId)) {
          toUser(userId, {
            t: "bet_ok",
            reqId,
            betId,
            panel: own.get(betId)!.panel,
            amount: own.get(betId)!.amount,
            ...(typeof payload.balance === "string" ? { balance: payload.balance } : {}),
          });
        }
      }
      feedFrame("bet", payload);
    },

    onBetSettled(payload) {
      const userId = String(payload.userId ?? "");
      const betId = String(payload.betId ?? "");
      if (userId && betId) {
        noteAutoSettlement(payload);
        const own = myBets.get(userId);
        const bet = own?.get(betId);
        const settledStatus = String(payload.status ?? "");
        const payout = money8(payload.payout, ZERO_MONEY);
        // Older bus events omitted `status`; a non-zero payout still proves a
        // credited cash-out. A crash loss has a zero payout and is not a win.
        const credited = settledStatus === "cashed_out" || settledStatus === "won" || (!settledStatus && payout !== ZERO_MONEY);
        if (bet) own!.set(betId, { ...bet, status: referenceBetStatus(settledStatus || (credited ? "cashed_out" : "lost")) });
        // A losing bet is a settlement, not a successful cash-out: emitting
        // `cashout_ok` for it would tell the player they were paid. The direct
        // cash-out response already told this player; do not pay twice.
        if (credited && rememberKey(settledBets, betId)) {
          toUser(userId, {
            t: "cashout_ok",
            betId,
            mult: mult2(payload.multiplier),
            payout,
            ...(typeof payload.reqId === "string" ? { reqId: payload.reqId } : {}),
            ...(typeof payload.balance === "string" ? { balance: payload.balance } : {}),
          });
        }
        if (typeof payload.balance === "string") balanceFrame(userId, payload.balance);
      }
      feedFrame("cashout", payload);
    },

    onWalletUpdated(payload) {
      const userId = String(payload.userId ?? "");
      if (!userId || typeof payload.balance !== "string") return;
      balanceFrame(userId, payload.balance);
      for (const session of autoSessions.values()) {
        if (session.userId === userId) guardAutoBalance(session, payload.balance);
      }
    },

    disconnectUser(userId) {
      stopAllAuto(userId, "SESSION_REVOKED");
      for (const state of states.values()) {
        if (state.identity.userId === userId) state.socket.disconnect(true);
      }
    },
  };
}
