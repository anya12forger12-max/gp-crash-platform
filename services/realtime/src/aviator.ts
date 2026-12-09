import { createHash, randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import type { Socket } from "socket.io";
import { checkResponsibleGaming } from "@gp/config";
import { ERROR_CODES } from "@gp/shared-types";

import { verifyHandshakeToken, type SocketIdentity } from "./auth.js";
import type { RealtimeEnv } from "./env.js";
import type { GameClient } from "./game-client.js";

/**
 * Classic-Aviator compatibility adapter.
 *
 * The canonical player app speaks `bet:place` / `round:tick` / `bet:accepted`.
 * The original Aviator client speaks `enterRoom` / `playBet` / `cashOut` and
 * listens for `gameState` / `finishGame` / `myInfo`. Both are transports over
 * the same authoritative Game service: this adapter only translates frames.
 * It holds no balance, decides no outcome and never computes a multiplier --
 * the legacy `target` becomes the Game service's server-enforced `autoCashout`.
 *
 * A legacy socket authenticates with the `cert` JWT it sends in `enterRoom`
 * (the original client reads it from the URL query). Until that token verifies
 * the socket joins no room, so an unauthenticated connection cannot read the
 * live feed. Every bet still goes through the same responsible-gaming check
 * and the same idempotent Game/wallet path as a canonical bet.
 */

export const AVIATOR_CLIENT_EVENTS = {
  enterRoom: "enterRoom",
  playBet: "playBet",
  cashOut: "cashOut",
} as const;

export const AVIATOR_SERVER_EVENTS = {
  gameState: "gameState",
  bettedUserInfo: "bettedUserInfo",
  myInfo: "myInfo",
  myBetState: "myBetState",
  history: "history",
  previousHand: "previousHand",
  finishGame: "finishGame",
  getBetLimits: "getBetLimits",
  recharge: "recharge",
  error: "error",
  success: "success",
} as const;

type Slot = "f" | "s";

interface OpenBet {
  betId: string;
  amount: string;
  target: string;
}

interface LegacyBetRow {
  _id: number;
  name: string;
  betAmount: number;
  cashoutAt: number;
  /** The player's auto-cashout intent, distinct from the settlement multiplier. */
  target: number;
  cashouted: boolean;
  date: number;
  /** Never emitted: used only to filter one player's `my-info` rows. */
  userId: string;
}

type Logger = {
  info: (o: unknown, m?: string) => void;
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
  debug: (o: unknown, m?: string) => void;
};

export interface AviatorAdapterOptions {
  env: RealtimeEnv;
  game: GameClient;
  io: { to(room: string): { emit(event: string, payload?: unknown): void } };
  room: string;
  now?: () => number;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  checkResponsibleGaming?: typeof checkResponsibleGaming;
  /**
   * Session liveness and revocation checks shared with the canonical socket
   * path. A legacy socket has no identity at handshake, so `enterRoom` is the
   * only place these can be enforced; skipping them there let a logged-out or
   * suspended player keep betting with a still-signed JWT.
   */
  sessionAlive?: (userId: string, sessionId: string | null) => Promise<boolean>;
  isSessionRevoked?: (sessionId: string) => boolean;
}

export interface AviatorAdapter {
  isLegacySocket(socket: Socket): boolean;
  authenticate(socket: Socket, payload: unknown): Promise<SocketIdentity | null>;
  playBet(socket: Socket, identity: SocketIdentity, payload: unknown): Promise<void>;
  cashOut(socket: Socket, identity: SocketIdentity, payload: unknown): Promise<void>;
  onRoundWaiting(payload: Record<string, unknown>): void;
  onRoundStarted(payload: Record<string, unknown>): void;
  onTick(payload: Record<string, unknown>): void;
  onCrash(payload: Record<string, unknown>): void;
  onBetPlaced(payload: Record<string, unknown>): void;
  onBetSettled(payload: Record<string, unknown>): void;
  onWalletUpdated(payload: Record<string, unknown>): void;
  myInfoByName(name: unknown, userId?: unknown): { status: boolean; data: Array<Omit<LegacyBetRow, "userId">> };
  topHistory(period: unknown): { data: Array<{ name: string; betAmount: number; cashoutAt: number }> };
}

const SLOTS: Slot[] = ["f", "s"];
const DEDUPE_MAX = 500;

function slotOf(value: unknown): Slot | null {
  return value === "f" || value === "s" ? value : null;
}

/** The legacy wire uses JSON numbers; the ledger uses 8-decimal strings. */
function moneyString(value: unknown, max: string): string | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const raw = String(value);
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(raw)) return null;
  try {
    const amount = new Decimal(raw);
    if (!amount.isFinite() || amount.lte(0) || amount.gt(max)) return null;
    return amount.toFixed(8);
  } catch {
    return null;
  }
}

/** `target` is a multiplier, not money; the 2dp wire value matches the client. */
function targetMultiplier(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1.01 || n > 10_000) return null;
  return Math.round(n * 100) / 100;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function remember(seeds: Set<string>, key: string): boolean {
  if (seeds.has(key)) return false;
  seeds.add(key);
  if (seeds.size > DEDUPE_MAX) {
    const oldest = seeds.values().next().value;
    if (typeof oldest === "string") seeds.delete(oldest);
  }
  return true;
}

/** Stable pseudonym: the public legacy feed must never carry an account id. */
function displayName(userId: string): string {
  return `player_${createHash("sha256").update(userId).digest("hex").slice(0, 12)}`;
}

export function createAviatorAdapter(opts: AviatorAdapterOptions): AviatorAdapter {
  const { env, game, io, room } = opts;
  const now = opts.now ?? (() => Date.now());
  const log = opts.logger ?? console;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const checkRg = opts.checkResponsibleGaming ?? checkResponsibleGaming;
  const maxBet = new Decimal(env.AVIATOR_MAX_BET);

  const openBets = new Map<string, Partial<Record<Slot, OpenBet>>>();
  // Slot occupancy cannot be published to openBets until the game call returns,
  // but playBet awaits RG and the game client. A double-tapped frame arrives
  // during that window; without this synchronous reservation both calls pass
  // the openBets check and the wallet is debited twice for one stake.
  const pendingSlots = new Set<string>();
  const usernames = new Map<string, string>();
  const usersByName = new Map<string, string>();
  const balances = new Map<string, string>();
  const hydrated = new Set<string>();
  const finishGameSent = new Set<string>();
  const historyRecorded = new Set<string>();
  const crashHistory: number[] = [];
  const settledHistory: LegacyBetRow[] = [];
  /** Settlements of the round currently in flight; becomes `previousHand` next round. */
  let roundSettled: LegacyBetRow[] = [];
  let previousHand: LegacyBetRow[] = [];
  let sequence = 0;
  const current = {
    roundId: "",
    GameState: "BET",
    time: now(),
    currentNum: 1,
    startedAt: 0,
  };

  const userRoom = (userId: string) => `user:${userId}`;
  const emitUser = (userId: string, event: string, payload: unknown) => io.to(userRoom(userId)).emit(event, payload);
  const emitRoom = (event: string, payload: unknown) => io.to(room).emit(event, payload);

  function registerName(userId: string, name: string): void {
    if (!name) return;
    usernames.set(userId, name);
    usersByName.set(name, userId);
    usersByName.set(displayName(userId), userId);
  }

  function publicRow(row: LegacyBetRow): Omit<LegacyBetRow, "userId"> {
    const { userId: _userId, ...rest } = row;
    return rest;
  }

  function toBettedUser(row: LegacyBetRow) {
    return {
      name: row.name,
      betAmount: row.betAmount,
      cashOut: row.cashoutAt,
      cashouted: row.cashouted,
      target: row.target,
      img: "",
      bot: false,
    };
  }

  function legacyUser(userId: string): Record<string, unknown> {
    const slots = openBets.get(userId) ?? {};
    const slotState = (slot: Slot) => {
      const bet = slots[slot];
      return {
        // The legacy `auto` flag means "repeat next round"; that is client-side
        // state in the original app, so it is never derived from a server bet.
        auto: false,
        betted: Boolean(bet),
        cashouted: false,
        betAmount: bet ? Number(bet.amount) : 0,
        cashAmount: 0,
        target: bet ? Number(bet.target) : 2,
      };
    };
    return {
      balance: Number(balances.get(userId) ?? "0"),
      userType: false,
      img: "",
      userName: usernames.get(userId) ?? displayName(userId),
      f: slotState("f"),
      s: slotState("s"),
    };
  }

  function settledUser(
    userId: string,
    slot: Slot,
    cashAmount: number,
    bet: OpenBet,
  ): Record<string, unknown> {
    const user = legacyUser(userId) as Record<string, unknown> & {
      f: Record<string, unknown>;
      s: Record<string, unknown>;
    };
    // Build the settled slot from the bet itself: `legacyUser` now sees no open
    // stake, but the original client reads `betAmount`/`target` back from the
    // finishGame frame to drive its auto-repeat controls.
    user[slot] = {
      ...user[slot],
      betted: false,
      cashouted: true,
      betAmount: Number(bet.amount),
      target: Number(bet.target),
      cashAmount,
    };
    return user;
  }

  /** Record a settled stake once, for both the REST history and `previousHand`. */
  function recordSettlement(
    userId: string,
    bet: OpenBet,
    payout: number,
    multiplier: number,
  ): LegacyBetRow {
    const row: LegacyBetRow = {
      _id: ++sequence,
      name: usernames.get(userId) ?? displayName(userId),
      betAmount: Number(bet.amount),
      cashoutAt: Number.isFinite(multiplier) ? multiplier : current.currentNum,
      target: Number(bet.target),
      cashouted: payout > 0,
      date: now(),
      userId,
    };
    if (remember(historyRecorded, bet.betId)) {
      settledHistory.push(row);
      roundSettled.push(row);
      while (settledHistory.length > env.AVIATOR_HISTORY_MAX) settledHistory.shift();
    }
    return row;
  }

  function liveBets() {
    const rows: Array<{
      name: string;
      betAmount: number;
      cashOut: number;
      cashouted: boolean;
      target: number;
      img: string;
      bot: boolean;
    }> = [];
    for (const [userId, slots] of openBets) {
      for (const slot of SLOTS) {
        const bet = slots[slot];
        if (!bet) continue;
        rows.push({
          name: usernames.get(userId) ?? displayName(userId),
          betAmount: Number(bet.amount),
          cashOut: current.currentNum,
          cashouted: false,
          target: Number(bet.target),
          img: "",
          bot: false,
        });
      }
    }
    return rows;
  }

  function gameState() {
    return {
      currentNum: current.currentNum,
      currentSecondNum: 0,
      GameState: current.GameState,
      // The original client computes elapsed flight time from server time.
      time: current.GameState === "BET" ? current.time : current.startedAt || current.time,
    };
  }

  function emitSnapshot(socket: Socket, identity: SocketIdentity): void {
    socket.emit(AVIATOR_SERVER_EVENTS.getBetLimits, {
      min: Number(env.AVIATOR_MIN_BET),
      max: Number(env.AVIATOR_MAX_BET),
    });
    socket.emit(AVIATOR_SERVER_EVENTS.myInfo, legacyUser(identity.userId));
    socket.emit(AVIATOR_SERVER_EVENTS.myBetState, legacyUser(identity.userId));
    socket.emit(AVIATOR_SERVER_EVENTS.gameState, gameState());
    socket.emit(AVIATOR_SERVER_EVENTS.history, [...crashHistory]);
    socket.emit(AVIATOR_SERVER_EVENTS.previousHand, previousHand.map(toBettedUser));
    socket.emit(AVIATOR_SERVER_EVENTS.bettedUserInfo, liveBets());
  }

  async function hydrate(userId: string): Promise<void> {
    if (hydrated.has(userId)) return;
    hydrated.add(userId);
    const serviceHeaders = { "x-service-token": env.SERVICE_TOKEN };
    const [user, wallet] = await Promise.allSettled([
      fetchImpl(`${env.AUTH_URL}/internal/users/${encodeURIComponent(userId)}`, {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(3000),
      }),
      fetchImpl(`${env.WALLET_URL}/internal/wallet/balances/${encodeURIComponent(userId)}`, {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(3000),
      }),
    ]);
    if (user.status === "fulfilled" && user.value.ok) {
      try {
        const body = (await user.value.json()) as { data?: { user?: { username?: string } } };
        const name = body.data?.user?.username;
        if (typeof name === "string" && name.length > 0) registerName(userId, name);
      } catch {
        /* a malformed read must not stop the socket from being useful */
      }
    }
    if (wallet.status === "fulfilled" && wallet.value.ok) {
      try {
        const body = (await wallet.value.json()) as { data?: { balance?: string } };
        if (typeof body.data?.balance === "string") balances.set(userId, body.data.balance);
      } catch {
        /* same */
      }
    }
  }

  async function currentRoundId(): Promise<string | null> {
    try {
      const round = await game.getCurrentRound?.();
      if (round?.roundId) {
        current.roundId = round.roundId;
        current.GameState = round.status === "waiting" ? "BET" : round.status === "running" ? "PLAYING" : "GAMEEND";
        current.time = round.startsAt ? new Date(round.startsAt).getTime() : now();
        current.startedAt = round.startedAt ? new Date(round.startedAt).getTime() : now();
        return round.roundId;
      }
    } catch (err) {
      log.warn({ err }, "aviator adapter could not read the live round");
    }
    return current.roundId || null;
  }

  async function authenticate(socket: Socket, payload: unknown): Promise<SocketIdentity | null> {
    const p = asRecord(payload);
    // `token` is the original client's field; `cert` is accepted so a caller
    // copying the URL parameter directly gets the same result.
    const verdict = verifyHandshakeToken(
      p.token ?? p.cert,
      env.JWT_ACCESS_SECRET,
      Math.floor(now() / 1000),
    );
    if (!verdict.ok) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "invalid or expired session" });
      return null;
    }
    const identity = verdict.identity;
    // A signed JWT is not a live session. `enterRoom` is the legacy dialect's
    // handshake, so it must apply the same two revocation gates the canonical
    // path applies in io.use: an explicit revocation event and the auth
    // service's `session:{sid}` key. Otherwise logout, suspension and password
    // reset leave the old cert usable until it expires.
    if (identity.sessionId && opts.isSessionRevoked?.(identity.sessionId)) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "session revoked" });
      return null;
    }
    if (opts.sessionAlive && !(await opts.sessionAlive(identity.userId, identity.sessionId ?? null).catch(() => false))) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "session revoked" });
      return null;
    }
    // A canonical socket clears this check at handshake. The legacy dialect has
    // no handshake token, so its `enterRoom` is the entry point: an excluded
    // account must not be able to even read the live feed. Fails closed.
    const rgVerdict = await checkRg({
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId: identity.userId,
      method: "GET",
      path: "/v1/realtime/connect",
    });
    if (!rgVerdict.allowed) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, {
        index: "f",
        message: rgVerdict.message ?? "blocked by a responsible gaming control",
      });
      return null;
    }
    registerName(identity.userId, identity.username ?? displayName(identity.userId));
    socket.data.identity = identity;
    socket.data.aviatorAuthenticated = true;
    void socket.join(room);
    void socket.join(userRoom(identity.userId));
    // A snapshot goes out immediately so the legacy UI is never left blank
    // while Auth/Wallet are read. Only send a replacement when those reads
    // actually changed something shown to the player.
    const before = JSON.stringify(legacyUser(identity.userId));
    emitSnapshot(socket, identity);
    void hydrate(identity.userId).then(() => {
      if (JSON.stringify(legacyUser(identity.userId)) !== before) emitSnapshot(socket, identity);
    });
    return identity;
  }

  async function playBet(socket: Socket, identity: SocketIdentity, payload: unknown): Promise<void> {
    const p = asRecord(payload);
    const slot = slotOf(p.type);
    const amount = moneyString(p.betAmount, maxBet.toString());
    const target = targetMultiplier(p.target ?? p.endTarget);
    if (!slot || !amount || !target) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot ?? "f", message: "invalid bet" });
      return;
    }
    const slots = openBets.get(identity.userId) ?? {};
    if (slots[slot]) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: "bet already placed" });
      return;
    }
    const reservation = `${identity.userId}:${slot}`;
    if (pendingSlots.has(reservation)) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: "bet already placed" });
      return;
    }
    pendingSlots.add(reservation);
    try {
      const verdict = await checkRg({
        url: env.RESPONSIBLE_GAMING_URL,
        serviceToken: env.SERVICE_TOKEN,
        userId: identity.userId,
        method: "POST",
        path: "/v1/games/instant/bets",
        amount,
        sessionId: identity.sessionId,
      });
      if (!verdict.allowed) {
        socket.emit(AVIATOR_SERVER_EVENTS.error, {
          index: slot,
          message: verdict.message ?? "blocked by a responsible gaming control",
        });
        return;
      }

      const roundId = await currentRoundId();
      if (!roundId) {
        socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: "no active round" });
        return;
      }

      const result = await game.placeBet({
        userId: identity.userId,
        roundId,
        amount,
        // The legacy slot is the canonical f/s panel; persist it with the bet.
        panel: slot,
        // The legacy target IS an auto-cashout multiplier. Game enforces it.
        autoCashout: target.toFixed(8),
        // One key per stake: the dual-bet model needs two distinct stakes in a
        // single round, and the Game service dedupes on this key.
        idempotencyKey: `aviator:${randomUUID()}`,
      });
      if (!result.ok) {
        socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: result.reason });
        if (result.code === ERROR_CODES.INSUFFICIENT_FUNDS || result.status === 422) {
          socket.emit(AVIATOR_SERVER_EVENTS.recharge);
        }
        return;
      }
      const latestSlots = openBets.get(identity.userId) ?? {};
      latestSlots[slot] = { betId: result.betId, amount, target: target.toFixed(2) };
      openBets.set(identity.userId, latestSlots);
      balances.set(identity.userId, result.balance);
      emitUser(identity.userId, AVIATOR_SERVER_EVENTS.myBetState, legacyUser(identity.userId));
      emitUser(identity.userId, AVIATOR_SERVER_EVENTS.myInfo, legacyUser(identity.userId));
      emitRoom(AVIATOR_SERVER_EVENTS.bettedUserInfo, liveBets());
      socket.emit(AVIATOR_SERVER_EVENTS.success, "bet accepted");
    } catch (err) {
      log.error({ err, userId: identity.userId }, "aviator playBet failed");
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: "could not place bet" });
    } finally {
      pendingSlots.delete(reservation);
    }
  }

  async function cashOut(socket: Socket, identity: SocketIdentity, payload: unknown): Promise<void> {
    const p = asRecord(payload);
    const slot = slotOf(p.type);
    const bet = slot ? openBets.get(identity.userId)?.[slot] : undefined;
    if (!slot || !bet) {
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot ?? "f", message: "no active bet" });
      return;
    }
    // `endTarget` is the client's intent, not the authority. The Game service
    // settles at the server's live multiplier and refuses late cash-outs.
    try {
      const result = await game.cashoutBet({ betId: bet.betId, userId: identity.userId });
      if (!result.ok) {
        socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: result.reason });
        return;
      }
      const multiplier = Number(result.multiplier ?? current.currentNum);
      recordSettlement(identity.userId, bet, Number(result.amount), Number.isFinite(multiplier) ? multiplier : current.currentNum);
      const latestSlots = openBets.get(identity.userId) ?? {};
      delete latestSlots[slot];
      openBets.set(identity.userId, latestSlots);
      balances.set(identity.userId, result.balance);
      if (!result.replay && remember(finishGameSent, bet.betId)) {
        emitUser(
          identity.userId,
          AVIATOR_SERVER_EVENTS.finishGame,
          settledUser(identity.userId, slot, Number(result.amount), bet),
        );
      }
      emitUser(identity.userId, AVIATOR_SERVER_EVENTS.myInfo, legacyUser(identity.userId));
      emitRoom(AVIATOR_SERVER_EVENTS.bettedUserInfo, liveBets());
      socket.emit(AVIATOR_SERVER_EVENTS.success, "cashout accepted");
    } catch (err) {
      log.error({ err, userId: identity.userId }, "aviator cashOut failed");
      socket.emit(AVIATOR_SERVER_EVENTS.error, { index: slot, message: "could not cash out" });
    }
  }

  return {
    isLegacySocket: (socket) => socket.handshake.query?.aviator === "1",

    authenticate,
    playBet,
    cashOut,

    onRoundWaiting(payload) {
      // `previousHand` is the hand that just ended: stakes settled during the
      // previous round, not the (already deleted) open-bet map.
      previousHand = roundSettled;
      roundSettled = [];
      openBets.clear();
      current.roundId = String(payload.roundId ?? current.roundId);
      current.GameState = "BET";
      current.time = payload.startsAt ? new Date(String(payload.startsAt)).getTime() : now();
      current.currentNum = 1;
      current.startedAt = 0;
      emitRoom(AVIATOR_SERVER_EVENTS.gameState, gameState());
      emitRoom(AVIATOR_SERVER_EVENTS.previousHand, previousHand.map(toBettedUser));
      emitRoom(AVIATOR_SERVER_EVENTS.bettedUserInfo, []);
    },

    onRoundStarted(payload) {
      current.roundId = String(payload.roundId ?? current.roundId);
      current.GameState = "PLAYING";
      current.startedAt = payload.startedAt ? new Date(String(payload.startedAt)).getTime() : now();
      current.currentNum = 1;
      emitRoom(AVIATOR_SERVER_EVENTS.gameState, gameState());
    },

    onTick(payload) {
      const value = Number(payload.multiplier);
      if (!Number.isFinite(value)) return;
      current.currentNum = Math.round(value * 100) / 100;
      emitRoom(AVIATOR_SERVER_EVENTS.gameState, gameState());
    },

    onCrash(payload) {
      const point = Number(payload.crashPoint);
      current.GameState = "GAMEEND";
      current.currentNum = Number.isFinite(point) ? point : current.currentNum;
      if (Number.isFinite(point)) {
        crashHistory.push(point);
        while (crashHistory.length > env.AVIATOR_HISTORY_MAX) crashHistory.shift();
      }
      emitRoom(AVIATOR_SERVER_EVENTS.gameState, gameState());
      emitRoom(AVIATOR_SERVER_EVENTS.history, [...crashHistory]);
    },

    onBetPlaced() {
      // The synchronous ack already told this player; this frame keeps the
      // public feed consistent for the other legacy clients in the room.
      emitRoom(AVIATOR_SERVER_EVENTS.bettedUserInfo, liveBets());
    },

    onBetSettled(payload) {
      const userId = String(payload.userId ?? "");
      const betId = String(payload.betId ?? "");
      const slots = openBets.get(userId);
      const slot = slots && (slots.f?.betId === betId ? "f" : slots.s?.betId === betId ? "s" : null);
      if (!slot) return;
      const payout = Number(payload.payout ?? 0);
      const multiplierValue = Number(payload.multiplier ?? 0);
      const bet = slots[slot]!;
      recordSettlement(userId, bet, payout, Number.isFinite(multiplierValue) ? multiplierValue : current.currentNum);
      delete slots[slot];
      if (remember(finishGameSent, betId)) {
        emitUser(userId, AVIATOR_SERVER_EVENTS.finishGame, settledUser(userId, slot, payout, bet));
      }
      emitRoom(AVIATOR_SERVER_EVENTS.bettedUserInfo, liveBets());
    },

    onWalletUpdated(payload) {
      const userId = String(payload.userId ?? "");
      if (typeof payload.balance === "string") balances.set(userId, payload.balance);
      emitUser(userId, AVIATOR_SERVER_EVENTS.myInfo, legacyUser(userId));
    },

    myInfoByName(name, authenticatedUserId) {
      // The gateway supplies the JWT subject. Falling back to the request body's
      // display name would let anyone who saw a player in the public feed read
      // that player's complete betting history by name.
      const userId = typeof authenticatedUserId === "string" && authenticatedUserId.length > 0
        ? authenticatedUserId
        : typeof name === "string" && name.length > 0
          ? usersByName.get(name)
          : undefined;
      if (!userId) return { status: false, data: [] };
      return { status: true, data: settledHistory.filter((row) => row.userId === userId).map(publicRow) };
    },

    topHistory(period) {
      const windowMs =
        period === "day" ? 86_400_000 : period === "month" ? 2_592_000_000 : period === "year" ? 31_536_000_000 : null;
      if (windowMs === null) return { data: [] };
      const cutoff = now() - windowMs;
      const rows = settledHistory
        .filter((row) => row.cashouted && row.date >= cutoff)
        .sort((a, b) => b.betAmount * b.cashoutAt - a.betAmount * a.cashoutAt)
        .slice(0, 10)
        .map((row) => ({ name: row.name, betAmount: row.betAmount, cashoutAt: row.cashoutAt }));
      return { data: rows };
    },
  };
}
