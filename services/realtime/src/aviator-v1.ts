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
import { isValidAmount, isValidBetId, type GameClient } from "./game-client.js";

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
  panel: 1 | 2;
  amount: string;
  autoCashout: string | null;
  status: string;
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

  const states = new Map<string, SocketState>();
  const balances = new Map<string, string>();
  const myBets = new Map<string, Map<string, MyBet>>();
  const history: string[] = [];
  const chat: Array<{ id: string; user: string; text: string; time: number }> = [];
  const settledBets = new Set<string>();
  const announcedBets = new Set<string>();
  let round: RoundState | null = null;

  const userRoom = (userId: string) => `aviator:v1:user:${userId}`;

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
  ): void {
    const code = aviatorCode(rawCode);
    const details = detailsFor(code);
    if (kind === "bet_err" && reqId) {
      respond(state, reqId, { t: "bet_err", reqId, code, message, details });
    } else if (kind === "cashout_err" && betId) {
      respond(state, reqId, { t: "cashout_err", betId, code, message, reqId, details });
    } else {
      const frame: V1Frame = { t: "error", code, message, requestId: reqId, details };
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
    errorFrame(state, undefined, "error", AVIATOR_ERROR_CODES.RATE_LIMITED, "too many requests on this connection");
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
        if (bet) own!.set(msg.betId, { ...bet, status: "cancelled" });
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

  function feedFrame(type: "bet" | "cashout", p: Record<string, unknown>): void {
    const item = {
      type,
      username: displayName(String(p.userId ?? "unknown")),
      amount: money8(p.amount, ZERO_MONEY),
      ...(p.multiplier != null ? { multiplier: mult2(p.multiplier) } : {}),
      ...(p.payout != null ? { payout: money8(p.payout, ZERO_MONEY) } : {}),
      time: now(),
    };
    broadcast({ t: "feed", list: [item] });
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
      return {
        roundId: value.roundId,
        status: value.status,
        seedHash: round?.seedHash || "pending",
        bettingEndsAt: epochMs(value.startsAt),
        flightStart: epochMs(value.startedAt),
      };
    } catch {
      return null;
    }
  }

  /** Snapshot first, with authoritative reads bounded; queued frames follow in order. */
  async function initialize(state: SocketState): Promise<void> {
    const [amount, current] = await Promise.all([
      readBalance(state.identity.userId),
      readRound(),
    ]);
    if (current) round = current;
    if (amount) balances.set(state.identity.userId, amount);
    else log.debug({ userId: state.identity.userId }, "aviator v1: wallet balance unavailable, using zero");

    state.socket.emit(AVIATOR_V1_FRAME_EVENT, snapshot(state.identity.userId));
    state.ready = true;
    for (const frame of state.queue.splice(0)) state.socket.emit(AVIATOR_V1_FRAME_EVENT, frame);
  }

  async function placeBet(state: SocketState, msg: Extract<AviatorClientMessage, { t: "bet" }>): Promise<void> {
    if (!isValidAmount(msg.amount, env.MAX_BET_AMOUNT)) {
      errorFrame(state, msg.reqId, "bet_err", ERROR_CODES.VALIDATION_ERROR, "invalid bet amount");
      return;
    }
    // Same control, same route and same fail-closed decision as the canonical bet path.
    const verdict = await checkRg({
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId: state.identity.userId,
      method: "POST",
      path: "/v1/games/instant/bets",
    });
    if (!verdict.allowed) {
      errorFrame(state, msg.reqId, "bet_err", verdict.code, verdict.message ?? "bet refused");
      return;
    }

    const currentRound = await readRound();
    if (currentRound) round = currentRound;
    if (!round || aviatorStateFromPlatform(round.status) !== "BETTING") {
      errorFrame(
        state,
        msg.reqId,
        "bet_err",
        AVIATOR_ERROR_CODES.NOT_IN_BETTING_PHASE,
        "betting is closed",
      );
      return;
    }

    try {
      // No second money path: the canonical GameClient / wallet flow is reused.
      const result = await game.placeBet({
        userId: state.identity.userId,
        roundId: round.roundId,
        amount: msg.amount,
        autoCashout: msg.autoCashout ? money8(msg.autoCashout) : undefined,
        // The client's reqId is the stable idempotency key for this stake.
        idempotencyKey: `aviator-v1:${msg.reqId}`,
      });
      if (!result.ok) {
        errorFrame(state, msg.reqId, "bet_err", result.code, result.reason);
        return;
      }
      const own = myBets.get(state.identity.userId) ?? new Map<string, MyBet>();
      own.set(result.betId, {
        betId: result.betId,
        panel: msg.panel,
        amount: msg.amount,
        autoCashout: msg.autoCashout ?? null,
        status: "placed",
      });
      myBets.set(state.identity.userId, own);
      announceKey(result.betId);
      const frame: V1Frame = {
        t: "bet_ok",
        reqId: msg.reqId,
        betId: result.betId,
        panel: msg.panel,
        amount: msg.amount,
        ...(result.balance ? { balance: result.balance } : {}),
      };
      respond(state, msg.reqId, frame);
      if (result.balance) balanceFrame(state.identity.userId, result.balance);
    } catch (err) {
      log.error({ err, userId: state.identity.userId }, "aviator v1 bet failed");
      errorFrame(state, msg.reqId, "bet_err", AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE, "could not place bet");
    }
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
      if (bet) own!.set(msg.betId, { ...bet, status: "cashed_out" });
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
      respond(state, msg.reqId, { t: "ok", reqId: msg.reqId, action: "auto_start" });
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
      const entry = {
        id: `chat:${now()}:${socket.id}`,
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

    socket.once("disconnect", () => {
      states.delete(socket.id);
      budgets.delete(socket.id);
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
      round = {
        roundId,
        status: "waiting",
        seedHash: String(payload.serverSeedHash ?? payload.seedHash ?? "pending"),
        bettingEndsAt,
      };
      // No crashPoint here: the outcome is unknown during the betting window.
      broadcast({
        t: "round_start",
        roundId,
        seedHash: round.seedHash,
        bettingEndsAt,
        state: "BETTING",
      });
    },

    onRoundStarted(payload) {
      const roundId = String(payload.roundId ?? round?.roundId ?? "");
      if (!roundId) return;
      const startedAt = epochMs(payload.startedAt);
      round = {
        roundId,
        status: "running",
        seedHash: round?.seedHash ?? "pending",
        ...(round?.bettingEndsAt !== undefined ? { bettingEndsAt: round.bettingEndsAt } : {}),
        ...(startedAt !== undefined ? { flightStart: startedAt } : {}),
      };
      broadcast({ t: "round_start", roundId, seedHash: round.seedHash, bettingEndsAt: startedAt ?? now(), state: "BETTING" });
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
      round = { roundId, status: "crashed", seedHash: round?.seedHash ?? "pending" };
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
        for (const bet of own.values()) if (bet.status === "placed") own.set(bet.betId, { ...bet, status: "crashed" });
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
            panel: payload.panel === 2 ? 2 : 1,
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
        const own = myBets.get(userId);
        const bet = own?.get(betId);
        if (bet) own!.set(betId, { ...bet, status: "cashed_out" });
        // The direct cash-out response already told this player; do not pay twice.
        if (rememberKey(settledBets, betId)) {
          toUser(userId, {
            t: "cashout_ok",
            betId,
            mult: mult2(payload.multiplier),
            payout: money8(payload.payout, ZERO_MONEY),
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
    },

    disconnectUser(userId) {
      for (const state of states.values()) {
        if (state.identity.userId === userId) state.socket.disconnect(true);
      }
    },
  };
}
