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
import { uuidV4, type PokerTableSnapshot } from "../api/client.js";
import { getApiBase } from "../api/config.js";
import type { AppDispatch, RootState } from "../app/store.js";
import {
  balanceUpdated,
  roundCrashed,
  roundSnapshot,
  roundTick,
  sessionRevoked,
} from "../app/store.js";
import { notificationAdded } from "../app/store.js";
import type { FeedEntry } from "./feed-slice.js";

export interface ServerToClient {
  /** Additive versioned Aviator protocol; canonical colon events remain active. */
  protocol: (p: { t?: string; reqId?: string; data?: Record<string, unknown>; ok?: boolean }) => void;
  "connection:ready": (p: { userId: string; heartbeatMs: number; feed: FeedEntry[] }) => void;
  "round:waiting": (p: { roundId: string; serverSeedHash: string; startsAt: string }) => void;
  "round:start": (p: { roundId: string; startedAt: string }) => void;
  "round:tick": (p: { roundId: string; multiplier: string; elapsedMs: number }) => void;
  "round:crash": (p: { roundId: string; crashPoint: string }) => void;
  "bet:accepted": (p: { betId: string; amount: string; balance: string }) => void;
  "bet:rejected": (p: { reason: string; code?: string }) => void;
  "bet:cashed_out": (p: { betId: string; payout: string; balance: string }) => void;
  "wallet:update": (p: { balance: string }) => void;
  "feed:all_bets": (e: FeedEntry) => void;
  "feed:live_wins": (e: FeedEntry) => void;
  "chat:message": (p: { username: string; text: string; at: number; vipTier?: string }) => void;
  "chat:snapshot": (p: { messages: Array<{ username: string; text: string; at: number; vipTier?: string }> }) => void;
  "server:ping": (p: { at: number }) => void;
  "session:revoked": (p: { reason?: string }) => void;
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
 * Without an explicit API origin, the socket must talk to the origin that
 * served this bundle. Hardcoding `http://localhost:8080` is only right on the
 * developer's machine: a WebView or a browser served from the platform edge
 * dialled its own localhost instead of the gateway, so the live feed and bets
 * silently never connected. The Vite dev server proxies /v1 and /ws to the
 * gateway, so same-origin is correct there too; `VITE_API_URL` still wins for
 * a Capacitor build that is not served by the gateway.
 *
 * Read lazily: the APK refreshes its gateway origin at boot (api/config.ts)
 * after this module is evaluated, and the socket must follow that value.
 */
function defaultRealtimeUrl(): string {
  return getApiBase() || (typeof window !== "undefined" ? window.location.origin : "http://localhost:8080");
}

/**
 * Where the realtime gateway lives.
 *
 * Derived from VITE_* at build time so the same bundle works in dev and prod,
 * and so the value is inspectable. The default matches the compose port.
 */
export const realtimeConfig = {
  // defaults to the gateway, which is the single entry point in a real
  // deployment: one origin, TLS terminated once, and the socket authenticated by
  // the same code that guards every REST route. Point VITE_REALTIME_URL straight
  // at the realtime service only for local debugging.
  // GitHub Actions sets an unset repository variable to an empty string, and
  // Vite bakes that value into the bundle. `??` therefore turned an *absent*
  // optional override into an empty socket URL/path, so OTA and APK builds
  // with no VITE_REALTIME_* config silently had no live feed. Treat empty as
  // unset too, matching the documented defaults.
  get url(): string {
    return (import.meta.env?.VITE_REALTIME_URL as string | undefined) || defaultRealtimeUrl();
  },
  path: (import.meta.env?.VITE_REALTIME_PATH as string | undefined) || "/ws",
} as const;

export interface RealtimeOptions {
  url: string;
  getState: () => RootState;
  dispatch: AppDispatch;
  /** notified on socket connect/disconnect/close so the UI needs no polling timer */
  onConnectionChange?: (connected: boolean) => void;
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
  const { getState, dispatch, onConnectionChange } = opts;
  const factory = opts.factory ?? io;

  const token = getState().session.accessToken;
  // created with `autoConnect: false` so handlers can be attached first
  const socket = factory(opts.url, {
    // The gateway authenticates the upgrade BEFORE dialling upstream, and
    // Socket.IO's `auth` frame only arrives after the 101. The old client put
    // the raw JWT in the query string, so it ended up in browser history,
    // proxy access logs and referral headers. Browsers can set a WebSocket
    // subprotocol, which is a handshake header (never part of the URL) and the
    // gateway already accepts `bearer.<jwt>` there. `auth` is kept for direct
    // connections to realtime and for sockets opened by native clients.
    auth: { token },
    ...(token ? { protocols: [`bearer.${token}`] } : {}),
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

  // The spec requires a revoked session to log the client out. Disconnecting
  // alone is not enough: the lifecycle would immediately reconnect with the
  // same token. Clear the store so decideRealtime closes the socket for good.
  socket.on("session:revoked", (payload) => {
    // The reason is a server code, never free text from the wire. An allowlist
    // keeps a hostile/compromised event from injecting UI copy while still
    // telling the player why they were signed out.
    const messages: Record<string, string> = {
      ACCOUNT_SUSPENDED: "This account has been suspended. Contact support if you believe this is a mistake.",
      PASSWORD_RESET: "Your password was reset. Please sign in again.",
      RG_EXCLUSION: "Your responsible-gaming exclusion is active. Please contact support.",
    };
    const reason = typeof payload?.reason === "string" ? payload.reason : "";
    dispatch(sessionRevoked(messages[reason] ?? "Your session was revoked. Please sign in again."));
    socket.disconnect();
  });

  socket.on("disconnect", () => {
    dispatch({ type: "feed/disconnected" });
    onConnectionChange?.(false);
  });

  socket.on("connect", () => {
    // a reconnect re-emits connection:ready, so ask for the feed again
    socket.emit("app:ping", {}, () => undefined);
    dispatch({ type: "feed/connected" });
    onConnectionChange?.(true);
  });

  socket.connect();
  activeSocket = socket;

  return {
    socket,
    connected: () => socket.connected,
    close: () => {
      // listeners are removed before disconnect, so notify explicitly
      onConnectionChange?.(false);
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

/** A fresh UUIDv4 per bet attempt, so a retry cannot double-place. */
export function newIdempotencyKey(): string {
  return uuidV4();
}
