/**
 * Typed socket.io client for the realtime gateway.
 *
 * Two things here are load-bearing and easy to get wrong:
 *
 * 1. **Listeners are attached before the socket connects.** The server emits
 *    `connection:ready` — carrying the current feed backfill — the instant the
 *    connection is established. A client that awaits `connect` before wiring its
 *    handlers misses that event and renders an empty feed until the next bet
 *    arrives. So the socket is created in a disconnected state, every handler is
 *    registered, and only then is `connect()` called.
 *
 * 2. **Every handler is registered in `attach()` before connect and torn down on
 *    disconnect**, so a reconnect cannot double-register and duplicate every
 *    feed row.
 */

import { io, type Socket } from "socket.io-client";
import type {
  ConnectionReadyPayload,
  RoundSnapshotPayload,
  ServerToClientEvents,
} from "@gp/shared-types";
import { getApiBase } from "../api/config.js";
import type { PokerTableSnapshot } from "../api/client.js";
import type { AppDispatch, RootState } from "../app/store.js";
import {
  balanceUpdated,
  errorRaised,
  roundCrashed,
  roundSnapshot,
  roundRestored,
  roundTick,
  sessionCleared,
} from "../app/store.js";
import { notificationAdded } from "../app/store.js";
import type { FeedEntry } from "./feed-slice.js";

export interface ServerToClient {
  "connection:ready": (p: ConnectionReadyPayload) => void;
  "round:waiting": (p: { roundId: string; serverSeedHash: string; startsAt: string }) => void;
  "round:start": (p: { roundId: string; startedAt: string }) => void;
  "round:tick": (p: { roundId: string; multiplier: string; elapsedMs: number }) => void;
  "round:crash": (p: { roundId: string; crashPoint: string; serverSeed?: string; clientSeed?: string; nonce?: number }) => void;
  "round:snapshot": (p: RoundSnapshotPayload) => void;
  "bet:accepted": (p: { betId: string; amount: string; balance: string }) => void;
  "bet:rejected": (p: { reason: string; code?: string }) => void;
  "bet:cashed_out": (p: { betId: string; payout: string; balance: string }) => void;
  "wallet:update": (p: { balance: string }) => void;
  "feed:all_bets": (e: FeedEntry) => void;
  "feed:live_wins": (e: FeedEntry) => void;
  "chat:message": (p: { username: string; text: string; at: number; vipTier?: string }) => void;
  "chat:snapshot": (p: { messages: Array<{ username: string; text: string; at: number; vipTier?: string }> }) => void;
  "server:ping": ServerToClientEvents["server:ping"];
  /** Gateway drain signal: reconnect now, never reuse a stale round. */
  "server:reconnect": ServerToClientEvents["server:reconnect"];
  /** Auth revoked this session: forget it everywhere and stop retrying. */
  "session:revoked": ServerToClientEvents["session:revoked"];
  "notification:bet.accepted": (p: {
    id: string; betId: string; amount: string; at: number;
  }) => void;
  "notification:bet.cashed_out": (p: {
    id: string; betId: string; payout: string; balance: string; at: number;
  }) => void;
  "notification:bet.rejected": (p: {
    id: string; betId: string; reason: string; code?: string; at: number;
  }) => void;
  "notification:round.crashed": (p: {
    id: string; roundId: string; crashPoint: string; at: number;
  }) => void;
  "notification:wallet.update": (p: {
    id: string; balance: string; direction: string; amount: string; at: number;
  }) => void;
  "notification:vip.claimed": (p: {
    id: string; claimed: string; loyaltyCoins: string; at: number;
  }) => void;
  "notification:responsible-gaming": (p: {
    id: string; type: string; note?: string; at: number;
  }) => void;
  /**
   * The shared poker table, fanned out to `poker:{tableId}`: spectator shape
   * only, so it can never carry anyone's hole cards. The seat's own view
   * (`poker:hand`, addressed to `user:{id}`) is the frame with hole cards in it.
   */
  "poker:table": (p: PokerTableSnapshot) => void;
  "poker:hand": (p: { tableId: string; view: PokerTableSnapshot }) => void;
}

export interface ClientToServer {
  "bet:place": (
    p: { roundId: string; amount: string; autoCashout?: string; idempotencyKey: string },
    ack: (r: { ok: boolean; betId?: string; reason?: string }) => void,
  ) => void;
  "bet:cashout": (p: { betId: string }, ack: (r: { ok: boolean }) => void) => void;
  "bet:cancel": (p: { betId: string }, ack: (r: { ok: boolean }) => void) => void;
  "chat:send": (p: { message: string }) => void;
  "app:ping": (p: Record<string, never>, ack: (r: { ok: boolean }) => void) => void;
  /** Join the table's room; once per screen open, no budget line server-side. */
  "poker:join": (p: { tableId: string }, ack: (r: { ok: boolean; reason?: string }) => void) => void;
}

type RealtimeSocket = Socket<ServerToClient, ClientToServer>;

/**
 * The API origin this bundle was built for, if any.
 *
 * A Capacitor build sets `VITE_API_URL` (the emulator uses
 * `http://10.0.2.2:8080`), and the WebView's own origin is `http://localhost`.
 * Defaulting the socket to `localhost:8080` therefore dialled the device
 * itself: the crash screen sat on "Not connected — betting is unavailable",
 * and chat, the live feed and notifications never connected either. One
 * build-time value has to configure both REST and the socket.
 */
/**
 * Where the realtime gateway lives.
 *
 * The getter matters: the gateway origin can be changed at runtime from
 * Settings/discovery and is shared with the REST client, so the socket must not
 * capture a build-time string at module load. `getApiBase()` is authoritative:
 * a stale `VITE_REALTIME_URL` baked into an APK must never leave sockets on an
 * old origin after REST has moved. The build-time value is only a fallback for
 * a client with no runtime origin at all (local debugging).
 */
export const realtimeConfig = {
  // defaults to the gateway, which is the single entry point in a real
  // deployment: one origin, TLS terminated once, and the socket authenticated by
  // the same code that guards every REST route.
  get url(): string {
    return (
      getApiBase() ||
      (import.meta.env?.VITE_REALTIME_URL as string | undefined) ||
      "http://localhost:8080"
    );
  },
  path: (import.meta.env?.VITE_REALTIME_PATH as string | undefined) ?? "/ws",
} as const;

export interface RealtimeOptions {
  url: string;
  getState: () => RootState;
  dispatch: AppDispatch;
  /** injectable for tests */
  factory?: typeof io;
}

export interface RealtimeConnection {
  socket: RealtimeSocket;
  close: () => void;
  connected: () => boolean;
}

/** Bet ids this client placed, so "My Bets" can be filtered locally. */
const ownBets = new Set<string>();

export function ownBetIds(): string[] {
  return [...ownBets];
}

export function forgetOwnBets(): void {
  ownBets.clear();
}

export function connectRealtime(opts: RealtimeOptions): RealtimeConnection {
  const { getState, dispatch } = opts;
  const factory = opts.factory ?? io;

  const token = getState().session.accessToken;
  // created with `autoConnect: false` so handlers can be attached first
  const socket = factory(opts.url, {
    // BOTH auth and query carry the token, and the reason is the gateway.
    // socket.io transmits `auth` as a payload frame *after* the 101 upgrade, so
    // a proxy that must authenticate before dialling upstream (to avoid opening
    // a connection for an unauthenticated client) cannot see it there. The
    // query string is visible pre-upgrade. Sending both means the same bundle
    // works direct-to-realtime and through the gateway.
    auth: { token },
    query: { token },
    path: realtimeConfig.path,
    transports: ["websocket"],
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
  }) as RealtimeSocket;

  // ---- every handler, registered while still disconnected ----
  socket.on("connection:ready", (p) => {
    dispatch({ type: "feed/replaced", payload: p.feed ?? [] });
    dispatch({ type: "feed/connected" });
  });

  socket.on("round:waiting", (p) => {
    dispatch(
      roundSnapshot({
        roundId: p.roundId,
        status: "waiting",
        startedAt: null,
        multiplier: 1,
        serverSeedHash: p.serverSeedHash,
      }),
    );
  });

  socket.on("round:start", (p) => {
    dispatch(
      roundSnapshot({
        roundId: p.roundId,
        status: "running",
        startedAt: Date.parse(p.startedAt),
        multiplier: 1,
      }),
    );
    // a new round clears the previous round's bets
    dispatch({ type: "feed/cleared" });
  });

  socket.on("round:tick", (p) => {
    dispatch(roundTick({ roundId: p.roundId, multiplier: Number(p.multiplier) }));
  });

  socket.on("round:crash", (p) => {
    dispatch(roundCrashed({ roundId: p.roundId, crashPoint: Number(p.crashPoint) }));
  });

  socket.on("round:snapshot", (p) => {
    // Replace, do not merge: anything held from the old socket is stale. The
    // server's myBets list is the authority for which bets are still live.
    ownBets.clear();
    for (const bet of p.myBets) ownBets.add(bet.betId);
    dispatch({
      type: "feed/mineReplaced",
      payload: p.myBets.map((bet) => ({
        betId: bet.betId,
        amount: bet.amount,
        balance: "",
        at: Date.now(),
        roundId: bet.roundId,
        status: bet.status,
      })),
    });
    dispatch(roundRestored({
      roundId: p.roundId,
      status: p.status,
      serverSeedHash: p.serverSeedHash,
      startsAt: p.startsAt,
      startedAt: p.startedAt,
      multiplier: p.multiplier !== undefined ? Number(p.multiplier) : undefined,
      crashPoint: p.crashPoint !== undefined ? Number(p.crashPoint) : undefined,
      balance: p.balance,
      recentHistory: p.recentHistory.map((r) => ({
        roundId: r.roundId,
        status: r.status,
        crashPoint: r.crashPoint !== undefined ? Number(r.crashPoint) : undefined,
        serverSeedHash: r.serverSeedHash,
        endedAt: r.endedAt,
      })),
    }));
  });

  socket.on("wallet:update", (p) => {
    dispatch(balanceUpdated(p.balance));
  });

  socket.on("bet:accepted", (p) => {
    ownBets.add(p.betId);
    dispatch({ type: "feed/ownBet", payload: p });
    dispatch(balanceUpdated(p.balance));
  });

  socket.on("bet:rejected", (p) => {
    dispatch({ type: "feed/rejected", payload: p });
  });

  socket.on("bet:cashed_out", (p) => {
    ownBets.delete(p.betId);
    dispatch({ type: "feed/cashedOut", payload: p });
    dispatch(balanceUpdated(p.balance));
  });

  socket.on("feed:all_bets", (entry) => {
    dispatch({ type: "feed/entry", payload: { entry, own: ownBets.size > 0 } });
  });

  socket.on("feed:live_wins", (entry) => {
    dispatch({ type: "feed/win", payload: entry });
  });

  socket.on("chat:message", (p) => {
    dispatch({
      type: "chat/message",
      payload: { id: `${p.at}-${p.username}`, username: p.username, text: p.text, at: p.at, vipTier: p.vipTier },
    });
  });

  socket.on("chat:snapshot", (p) => {
    dispatch({
      type: "chat/replaced",
      payload: (p.messages ?? []).map((m) => ({
        id: `${m.at}-${m.username}`,
        username: m.username,
        text: m.text,
        at: m.at,
        vipTier: m.vipTier,
      })),
    });
  });

  socket.on("notification:bet.accepted", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "bet.accepted",
      title: "Bet accepted",
      body: `Your ${p.amount} stake on round ${p.betId.slice(0, 8)} was accepted.`,
      at: p.at,
      read: false,
      link: "/history",
    }));
  });

  socket.on("notification:bet.cashed_out", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "bet.cashed_out",
      title: "Bet cashed out",
      body: `You cashed out ${p.payout} on round ${p.betId.slice(0, 8)}. New balance: ${p.balance}.`,
      at: p.at,
      read: false,
      link: "/history",
    }));
  });

  socket.on("notification:bet.rejected", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "bet.rejected",
      title: "Bet rejected",
      body: `Your bet on round ${p.betId.slice(0, 8)} was refused: ${p.reason}`,
      at: p.at,
      read: false,
      link: "/history",
    }));
  });

  socket.on("notification:round.crashed", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "round.crashed",
      title: "Round crashed",
      body: `Round ${p.roundId.slice(0, 8)} crashed at ${Number(p.crashPoint).toFixed(2)}×.`,
      at: p.at,
      read: false,
      link: "/crash",
    }));
  });

  socket.on("notification:wallet.update", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "wallet.update",
      title: "Wallet updated",
      body: `Your balance is now ${p.balance} (${p.direction}: ${p.amount}).`,
      at: p.at,
      read: false,
      link: "/wallet",
    }));
  });

  socket.on("notification:vip.claimed", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "vip.claimed",
      title: "Rakeback claimed",
      body: `You claimed ${p.claimed} rakeback. Loyalty coins: ${p.loyaltyCoins}.`,
      at: p.at,
      read: false,
      link: "/vip",
    }));
  });

  socket.on("notification:responsible-gaming", (p) => {
    dispatch(notificationAdded({
      id: p.id,
      type: "responsible-gaming",
      title: "Responsible gaming",
      body: p.note ?? "A responsible gaming control was updated on your account.",
      at: p.at,
      read: false,
      link: "/responsible-gaming",
    }));
  });

  /**
   * A drain signal from a gateway being taken out of rotation. The socket.io
   * manager normally reconnects on the following close, but waiting for that
   * close left the last round and its bets on screen; clear them here and ask
   * for a fresh authoritative snapshot rather than merging with stale state.
   */
  socket.on("server:reconnect", () => {
    forgetOwnBets();
    socket.io.reconnection(true);
    dispatch({ type: "feed/cleared" });
    dispatch({ type: "feed/disconnected" });
    dispatch(roundRestored({ roundId: null, status: "idle" }));
    socket.emit("app:ping", {}, () => undefined);
    if (!socket.connected) socket.connect();
  });

  /**
   * Auth revokes sessions on logout, reset and suspension. A revoked token must
   * not keep a live authenticated socket or be retried forever with the same
   * dead credentials, so the manager is stopped before the socket is closed.
   */
  socket.on("session:revoked", () => {
    forgetOwnBets();
    socket.io.reconnection(false);
    // Remove listeners before disconnecting: a late `disconnect` frame must not
    // repopulate feed state after the user-scoped reset below.
    socket.removeAllListeners();
    socket.disconnect();
    dispatch(sessionCleared());
    dispatch(errorRaised("Your session was revoked. Sign in again to continue."));
  });

  /**
   * Answer the server's heartbeat. The realtime service emits `server:ping`
   * every HEARTBEAT_MS (25s) and disconnects any socket with no *client*
   * traffic for STALE_SOCKET_MS (60s). Emitting `app:ping` only on `connect`
   * left an idle player -- watching a round without betting -- dropped after a
   * minute: the crash screen fell to "Reconnecting" and betting was refused.
   * Replying here is a keep-alive, not a game intent, so the server does not
   * charge it to the per-connection event budget.
   */
  socket.on("server:ping", () => {
    socket.emit("app:ping", {}, () => undefined);
  });

  socket.on("disconnect", () => {
    dispatch({ type: "feed/disconnected" });
  });

  socket.on("connect", () => {
    // a reconnect re-emits connection:ready, so ask for the feed again
    socket.emit("app:ping", {}, () => undefined);
    dispatch({ type: "feed/connected" });
  });

  socket.connect();
  activeSocket = socket;

  return {
    socket,
    connected: () => socket.connected,
    close: () => {
      socket.removeAllListeners();
      socket.disconnect();
      if (activeSocket === socket) activeSocket = null;
    },
  };
}

/**
 * The live socket, for the one screen that needs to observe server outcomes directly.
 *
 * Narrow on purpose: betting goes through the provider's API, because a component
 * should not hand-roll acknowledgements. What a screen legitimately cannot get from
 * that API is the *server-initiated* outcome -- the payout for a bet that cashed out,
 * which the UI must display exactly as returned.
 */
let activeSocket: RealtimeSocket | null = null;

export function realtimeSocket(): RealtimeSocket | null {
  return activeSocket;
}

/**
 * A fresh UUIDv4 per money attempt, so a retry cannot double-place.
 *
 * The value doubles as the Aviator protocol `reqId`. UUIDv4 is required here:
 * the realtime bridge forwards a UUID key verbatim to Game, so a lost envelope
 * reply followed by the canonical fallback replays the *same* wallet key
 * instead of minting a second bet.
 */
export function newIdempotencyKey(): string {
  // `in` checks narrow `crypto` to `never` here: the DOM type always declares
  // both methods, so TypeScript treats the negative branch as unreachable and
  // the second check sees `never`. Bind the global once with an optional type
  // so the fallback still compiles in environments without Web Crypto.
  const webCrypto: Crypto | undefined =
    typeof globalThis.crypto === "object" ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.randomUUID === "function") return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
