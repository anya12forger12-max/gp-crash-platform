import type { Server as HttpServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { Server, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import Redis from "ioredis";
import jwt from "jsonwebtoken";

import { ERROR_CODES, LEGACY_VIEW_TOKEN_TYPE, type InternalEventType } from "@gp/shared-types";
import { checkResponsibleGaming, walletServiceToken } from "@gp/config";
import type { EventBus, EventEnvelope } from "@gp/event-bus";

import {
  AVIATOR_CLIENT_EVENTS,
  AVIATOR_SERVER_EVENTS,
  createAviatorAdapter,
  type AviatorAdapter,
  type LegacyStateEvent,
  type LegacyStateFanout,
} from "./aviator.js";
import {
  identityStillAuthorized,
  sessionStillLive,
  tokenFromGatewayHeader,
  verifyHandshakeToken,
  type SessionStore,
  type SocketIdentity,
} from "./auth.js";
import { allowedOrigin, parseOrigins } from "./cors.js";
import type { RealtimeEnv } from "./env.js";
import { HttpGameClient, isValidAmount, isValidBetId, type GameClient } from "./game-client.js";

/**
 * Realtime gateway: the WebSocket surface for the crash game.
 *
 * Spec: 04_REALTIME_EVENTS.md Part 1. The socket authenticates on handshake with
 * the same access token the REST gateway accepts, joins `game:crash` plus its own
 * `user:{id}` room, forwards client bet intents to the Game service, and fans
 * internal events out to the right rooms.
 *
 * The realtime layer is deliberately a *transport*. It holds no balance, decides
 * no outcome, and never computes a multiplier: those belong to Game, and a bug
 * here cannot change a result, only delay or misroute the news of one.
 */

/** Public events the server pushes. Names are the spec's contract with the app. */
export const SERVER_EVENTS = {
  roundWaiting: "round:waiting",
  roundStart: "round:start",
  roundTick: "round:tick",
  roundCrash: "round:crash",
  roundSnapshot: "round:snapshot",
  betAccepted: "bet:accepted",
  betRejected: "bet:rejected",
  betCashedOut: "bet:cashed_out",
  walletUpdate: "wallet:update",
  feedAllBets: "feed:all_bets",
  feedLiveWins: "feed:live_wins",
  pokerTable: "poker:table",
  pokerHand: "poker:hand",
  hello: "connection:ready",
  /** Gateway drain notice: clear transient state and reconnect to a live node. */
  serverReconnect: "server:reconnect",
  chatMessage: "chat:message",
  chatSnapshot: "chat:snapshot",
  /** Auth publishes `session.revoked`; the app uses this frame to force logout. */
  sessionRevoked: "session:revoked",
  // In-app notifications: the player-facing twin of the domain frames above.
  // The web client subscribes to these (`notification:*`) to surface what
  // happened to *this* player; the domain frames above carry the same fact to
  // the screens. Both are emitted, so a client that listens to either sees the
  // event exactly once per occurrence.
  notificationBetAccepted: "notification:bet.accepted",
  notificationBetCashedOut: "notification:bet.cashed_out",
  notificationBetRejected: "notification:bet.rejected",
  notificationRoundCrashed: "notification:round.crashed",
  notificationWalletUpdate: "notification:wallet.update",
  notificationVipClaimed: "notification:vip.claimed",
  notificationResponsibleGaming: "notification:responsible-gambling",
} as const;

export const CLIENT_EVENTS = {
  betPlace: "bet:place",
  betCashout: "bet:cashout",
  betCancel: "bet:cancel",
  pingCheck: "app:ping",
  chatSend: "chat:send",
  pokerJoin: "poker:join",
} as const;

export const GAME_ROOM = "game:crash";

/**
 * A fixed-window budget of client events, per connection.
 *
 * Fixed window rather than a token bucket on purpose: the thing being protected is the
 * game service's request rate, and a bucket would keep this class more intricate than
 * the guarantee it provides. The boundary is slightly bursty -- a client can spend the
 * whole budget at the end of one window and again at the start of the next -- which for
 * an abuse ceiling is the right trade.
 */
export class ConnectionEventBudget {
  private count = 0;
  private windowStart: number;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {
    this.windowStart = now();
  }

  /** True when the event is within budget; false means the caller should reject it. */
  take(): boolean {
    const t = this.now();
    if (t - this.windowStart >= this.windowMs) {
      this.windowStart = t;
      this.count = 0;
    }
    this.count += 1;
    return this.count <= this.max;
  }

  get used(): number {
    return this.count;
  }
}

export interface FeedEntry {
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
  game: string;
  at: number;
}

/** Bounded per-room ring buffer: the feed is a UI convenience, not an audit log. */
export class BoundedFeed {
  constructor(private readonly limit: number) {}
  private items: FeedEntry[] = [];

  push(entry: FeedEntry): void {
    this.items.push(entry);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
  }

  all(): FeedEntry[] {
    return [...this.items];
  }

  get size(): number {
    return this.items.length;
  }
}

export interface RealtimeOptions {
  env: RealtimeEnv;
  game: GameClient;
  eventBus: EventBus;
  /**
   * Injectable for tests, and the seam that keeps this control honest: the same shape the
   * gateway uses, so a test can make the RG service refuse a bet, or be unreachable, and
   * assert the bet does not reach the game service either way.
   */
  checkResponsibleGaming?: typeof checkResponsibleGaming;
  /**
   * Live-session store for access tokens. Production injects a Redis client;
   * without one every handshake is refused, because a token cannot be revoked
   * on a socket that outlives its HTTP equivalent.
   */
  sessionStore?: SessionStore;
  /**
   * The http server to mount sockets on. When omitted socket.io creates its own
   * server, which is what a standalone deployment wants.
   */
  httpServer?: HttpServer;
  /** injectable for tests; receives the same httpServer */
  createServer?: (httpServer?: HttpServer) => Server;
  now?: () => number;
  /** Injectable for the Aviator adapter's read-only Auth/Wallet hydration. */
  fetchImpl?: typeof fetch;
  /** Injectable cross-instance state replication (tests can use an in-memory bus). */
  stateFanout?: LegacyStateFanout;
  logger?: { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void; debug: (o: unknown, m?: string) => void };
}

export interface RealtimeHandle {
  io: Server;
  stopSubscriptions: () => Promise<void>;
  shutdown: () => Promise<void>;
  feed: BoundedFeed;
  /** Aviator frame translator; the legacy REST compatibility routes read its history. */
  aviator: AviatorAdapter;
  connectionCount: () => number;
  /** Legacy Aviator sockets still waiting for `enterRoom` (for health checks/tests). */
  pendingLegacyCount: () => number;
}

export function anonFor(userId: string): string {
  /**
   * Never broadcast a raw id: the public bet feed shows this instead, so the feed leaks
   * no account identifier.
   *
   * This is deliberately a *stable* per-player alias -- the same player should look the
   * same from one bet to the next. The old comment claimed it was not a stable
   * pseudonymous id, which was simply wrong.
   *
   * Unlike the two money keys it feeds, a collision here is cosmetic: the value is only
   * ever a display name in a room every player can already see, so two players sharing
   * one alias reveals nothing. It was a 32-bit digest truncated to five base36 characters
   * though, which is a narrow space to be choosing aliases from -- and it was the same
   * copy-pasted shape as the two genuine money defects, so it is fixed with them.
   */
  return `player_${createHash("sha256").update(userId).digest("hex").slice(0, 16)}`;
}

const LEGACY_STATE_CHANNEL = "aviator:state";

/**
 * EventBus channels are Pub/Sub, so every realtime instance receives the same
 * state event while the durable stream's consumer group still delivers each
 * settlement to exactly one instance. That one instance emits the socket frame
 * (the Redis adapter copies it to every node); peers only update local state.
 */
function channelStateFanout(
  eventBus: EventBus,
  log: { error: (o: unknown, m?: string) => void },
): LegacyStateFanout {
  return {
    publish(event: LegacyStateEvent): void {
      void eventBus
        .publishChannel(LEGACY_STATE_CHANNEL, event as unknown as Record<string, unknown>)
        .catch((err: unknown) => log.error({ err }, "aviator state fan-out publish failed"));
    },
    subscribe(handler: (event: LegacyStateEvent) => void): () => void {
      let stopped = false;
      let stop: (() => Promise<void>) | undefined;
      void eventBus
        .subscribeChannel(LEGACY_STATE_CHANNEL, (message) => handler(message as unknown as LegacyStateEvent))
        .then((s) => {
          if (stopped) void s();
          else stop = s;
        })
        .catch((err: unknown) => log.error({ err }, "aviator state fan-out subscribe failed"));
      return () => {
        stopped = true;
        void stop?.();
      };
    },
  };
}

export function buildRealtime(opts: RealtimeOptions): RealtimeHandle {
  const { env, game, eventBus } = opts;
  const now = opts.now ?? (() => Date.now());
  const log = opts.logger ?? console;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const feed = new BoundedFeed(env.FEED_MAX);
  const chatHistory: Array<{ username: string; text: string; at: number }> = [];
  const CHAT_MAX = 100;
  // at-least-once delivery means a settlement event can arrive twice. The
  // durable fan-out replay uses the same betId, so the public feeds must not
  // show the same win twice even when the read model itself is idempotent.
  const settledFeedSeen = new Set<string>();
  const SETTLED_FEED_MAX = 5000;
  const rememberSettledFeed = (betId: string): boolean => {
    if (!betId) return true;
    if (settledFeedSeen.has(betId)) return false;
    settledFeedSeen.add(betId);
    if (settledFeedSeen.size > SETTLED_FEED_MAX) {
      const oldest = settledFeedSeen.values().next().value;
      if (oldest) settledFeedSeen.delete(oldest);
    }
    return true;
  };

  /**
   * Process-wide for this gateway instance: the number of legacy sockets that
   * have connected but have not completed `enterRoom`. It is incremented at
   * handshake and released either on successful authentication or on disconnect,
   * so a client that never sends a cert cannot accumulate sockets indefinitely.
   */
  let pendingLegacyCount = 0;
  // Revoked session ids observed on the durable event stream. A socket that
  // outlives a logout-all/suspension must not keep reading feeds or betting.
  const revokedSessions = new Set<string>();
  const releasePendingLegacy = (socket: Socket): void => {
    if (socket.data.legacyPendingCounted !== true) return;
    socket.data.legacyPendingCounted = false;
    pendingLegacyCount = Math.max(0, pendingLegacyCount - 1);
  };

  // The socket handshake is a browser cross-origin request too. Echo only
  // allowlisted origins (with credentials); a wildcard here would let any site
  // open a player socket and read the live feed.
  const corsOrigins = parseOrigins(env.CORS_ORIGIN, env.NODE_ENV === "production");
  const socketCors = {
    origin: (origin: string | undefined, callback: (err: Error | null, allow: boolean) => void) =>
      callback(null, allowedOrigin(origin, corsOrigins) !== null),
    credentials: true,
  };
  const io = opts.createServer
    ? opts.createServer(opts.httpServer)
    : opts.httpServer
      ? new Server(opts.httpServer, { cors: socketCors })
      : new Server({ cors: socketCors });

  /**
   * The legacy Aviator client translates game frames, not platform rules: it
   * dials a single socket without a handshake token and authenticates later
   * with `enterRoom { token }`. That socket is marked by the gateway (or by a
   * direct `?aviator=1` caller) and is kept in a pending state until it sends a
   * valid token -- it joins no room and receives no snapshot before then.
   */
  const aviator = createAviatorAdapter({
    env,
    game,
    io,
    room: GAME_ROOM,
    now,
    logger: log,
    fetchImpl: opts.fetchImpl,
    checkResponsibleGaming: opts.checkResponsibleGaming,
    sessionStore: opts.sessionStore,
    isSessionRevoked: (sessionId) => revokedSessions.has(sessionId),
    stateFanout: opts.stateFanout ?? channelStateFanout(eventBus, log),
  });

  // ---- authentication and player-protection on handshake ----
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      ?? socket.handshake.query?.token
      ?? tokenFromGatewayHeader(socket.handshake.headers as Record<string, unknown>);
    // The marker, not the presence of a token, decides which protocol this
    // socket speaks. A legacy client that echoes a token in its handshake still
    // authenticates with `enterRoom`, like the original app does.
    if (socket.handshake.query?.aviator === "1") {
      if (pendingLegacyCount >= env.MAX_PENDING_LEGACY_SOCKETS) {
        log.warn(
          { socketId: socket.id, pendingLegacyCount, max: env.MAX_PENDING_LEGACY_SOCKETS },
          "refusing legacy socket: too many pending handshakes",
        );
        return next(
          Object.assign(new Error("legacy socket limit reached"), {
            data: { code: ERROR_CODES.RATE_LIMITED },
          }),
        );
      }
      pendingLegacyCount += 1;
      socket.data.legacyPendingCounted = true;
      socket.data.aviatorPending = true;
      return next();
    }
    const verdict = verifyHandshakeToken(token, env.JWT_ACCESS_SECRET, Math.floor(now() / 1000));
    if (!verdict.ok) {
      // a distinct code per failure so the client knows to refresh vs give up
      const code =
        verdict.reason === "missing"
          ? ERROR_CODES.UNAUTHORIZED
          : verdict.reason === "expired"
            ? "TOKEN_EXPIRED"
            : ERROR_CODES.UNAUTHORIZED;
      return next(Object.assign(new Error(verdict.reason), { data: { code } }));
    }
    // A signed token is not a live session: logout, password reset and
    // suspension delete `session:<sid>`, and a stolen socket token must die
    // with it rather than stay connected for the rest of its TTL.
    if (!(await sessionStillLive(opts.sessionStore, verdict.identity))) {
      return next(Object.assign(new Error("session revoked"), { data: { code: ERROR_CODES.UNAUTHORIZED } }));
    }
    if (verdict.identity.sessionId && revokedSessions.has(verdict.identity.sessionId)) {
      return next(Object.assign(new Error("session revoked"), { data: { code: ERROR_CODES.UNAUTHORIZED } }));
    }
    socket.data.identity = verdict.identity as SocketIdentity;

    /**
     * Responsible gaming, before the connection exists.
     *
     * Betting is already gated, but the handshake is where a *self-excluded* account has
     * to be stopped. The invariant the responsible-gaming service states is that such an
     * account must not be able to "read, bet, deposit, or withdraw -- not even to see its
     * own balance", and a connected socket is a read: it receives the round feed and every
     * live win on the platform. Checking only at bet time left an excluded player able to
     * sit on a live feed indefinitely.
     *
     * Action `read` is the right one to ask about. The RG service evaluates exclusion
     * *before* its `action === "read"` early return, so this asks precisely "may this
     * account exist at all" -- and it does not make a player who is merely over a loss
     * limit unable to connect, which would be wrong: they should be able to sign in and
     * see why they cannot bet.
     *
     * Fails closed, like the gateway and like the bet path. An unreachable control means no
     * socket is established, which is a larger blast radius than refusing one bet -- and it
     * is the same trade, for the same reason: an outage must not quietly reopen a player
     * protection at the moment it is needed.
     */
    const checkRg = opts.checkResponsibleGaming ?? checkResponsibleGaming;
    void (async () => {
      const identity = socket.data.identity as SocketIdentity;
      const rgVerdict = await checkRg({
        url: env.RESPONSIBLE_GAMING_URL,
        serviceToken: env.SERVICE_TOKEN,
        userId: identity.userId,
        method: "GET",
        path: "/v1/realtime/connect",
      });
      if (!rgVerdict.allowed) {
        log.warn({ userId: identity.userId, code: rgVerdict.code }, "refusing socket: responsible gaming control");
        next(
          Object.assign(new Error(rgVerdict.message ?? "blocked by a responsible gaming control"), {
            data: { code: rgVerdict.code ?? "BLOCKED" },
          }),
        );
        return;
      }
      next();
    })();
  });

  io.on("connection", (socket) => {
    // A legacy socket has no identity until `enterRoom` supplies a valid cert.
    const identity = socket.data.identity as SocketIdentity | undefined;
    const avatar = identity?.userId ?? `pending:${socket.id}`;

    // ---- liveness: spec says ping every 25s and disconnect stale sockets ----
    const lastSeen = { at: now() };
    /** The one poker room this socket follows; see the poker:join handler. */
    let followedTable: string | null = null;
    const onAny = () => {
      lastSeen.at = now();
    };
    socket.onAny(onAny);

    const heartbeat = setInterval(() => {
      void (async () => {
        // Auth revokes `session:<sid>` on logout, reset and suspension, and an
        // access token is only valid for 15 minutes. A socket can stay open far
        // longer than either, so the handshake verdict must be refreshed on a
        // timer as well -- not just when the client happens to send a bet.
        const liveIdentity = socket.data.identity as SocketIdentity | undefined;
        if (liveIdentity && !(await identityStillAuthorized(opts.sessionStore, liveIdentity))) {
          log.warn({ userId: liveIdentity.userId, socketId: socket.id }, "disconnecting socket with expired session");
          socket.emit("session:revoked", {});
          socket.disconnect(true);
          return;
        }
        if (now() - lastSeen.at > env.STALE_SOCKET_MS) {
          log.warn({ userId: avatar, socketId: socket.id }, "disconnecting stale socket");
          socket.disconnect(true);
          return;
        }
        socket.emit("server:ping", { at: now() });
      })();
    }, env.HEARTBEAT_MS);

    socket.on("disconnect", () => {
      clearInterval(heartbeat);
      socket.offAny(onAny);
    });

    /**
     * Re-authorize an identity that was verified at the handshake (or at
     * `enterRoom`) before any action that uses it. The cached identity alone is
     * not authoritative: the session can be revoked or the token can expire
     * while the socket stays open. Both failure modes end the connection so a
     * client cannot keep retrying against a dead identity.
     */
    const requireLive = async (id: SocketIdentity, ack?: Ack): Promise<boolean> => {
      if (await identityStillAuthorized(opts.sessionStore, id)) return true;
      log.warn({ userId: id.userId, socketId: socket.id }, "refusing event: session revoked or expired");
      socket.emit("session:revoked", {});
      if (typeof ack === "function") {
        ack({ ok: false, reason: "session revoked or expired", code: ERROR_CODES.UNAUTHORIZED });
      }
      socket.disconnect(true);
      return false;
    };

    /**
     * Per-connection event budget.
     *
     * Enforced here rather than per handler so no client event can skip it by accident,
     * and so an over-budget event is refused *before* it turns into game-service traffic.
     * Only intents are charged: the server's own heartbeat does not go through this, and
     * a keep-alive ping is not what the budget is protecting against.
     */
    const budget = new ConnectionEventBudget(
      env.SOCKET_MAX_EVENTS_PER_WINDOW,
      env.SOCKET_EVENTS_WINDOW_MS,
      now,
    );
    const withinBudget = (ack?: Ack): boolean => {
      if (budget.take()) return true;
      /**
       * Refused on the channel the client already handles, not a new event name.
       *
       * Emitting an undeclared `server:error` would leave the web client with a frame it
       * does not subscribe to, so the player would see nothing at all when they tripped
       * the ceiling -- silence is a bad way to say "slow down".
       */
      const reason = "too many requests on this connection";
      io.to(`user:${avatar}`).emit(SERVER_EVENTS.betRejected, {
        reason,
        code: ERROR_CODES.RATE_LIMITED,
      });
      if (typeof ack === "function") ack({ ok: false, reason, code: ERROR_CODES.RATE_LIMITED });
      return false;
    };

    /**
     * ---- legacy Aviator transport ----
     *
     * These three events are the entire original client contract. Until
     * `enterRoom` verifies the cert, this socket is in no room and the adapter
     * refuses bets/cash-outs. Canonical events are not registered for it, so a
     * legacy client cannot accidentally drive the platform's richer protocol.
     */
    if (socket.data.aviatorPending === true) {
      let legacyIdentity: SocketIdentity | null = null;
      /**
       * A legacy socket is invisible to the game until it authenticates, but it
       * still costs a connection and a place in the pending queue. Refuse to let
       * a client leave that queue occupied forever just by never sending a cert.
       */
      const handshakeTimer = setTimeout(() => {
        log.warn({ socketId: socket.id }, "legacy socket handshake timed out");
        socket.disconnect(true);
      }, env.LEGACY_HANDSHAKE_TIMEOUT_MS);
      handshakeTimer.unref();
      socket.on("disconnect", () => {
        clearTimeout(handshakeTimer);
        releasePendingLegacy(socket);
      });

      const legacyBudget = new ConnectionEventBudget(
        env.SOCKET_MAX_EVENTS_PER_WINDOW,
        env.SOCKET_EVENTS_WINDOW_MS,
        now,
      );
      const legacyAllowed = (): boolean => {
        if (legacyBudget.take()) return true;
        socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "too many requests" });
        return false;
      };

      socket.on(
        AVIATOR_CLIENT_EVENTS.enterRoom,
        (raw: unknown, ack?: (response: { ok: boolean; viewToken?: string; reason?: string }) => void) => {
          if (!legacyAllowed()) {
            if (typeof ack === "function") ack({ ok: false, reason: "too many requests" });
            return;
          }
          void aviator.authenticate(socket, raw)
            .then((verified) => {
              if (!verified) {
                if (typeof ack === "function") ack({ ok: false, reason: "invalid or expired session" });
                return;
              }
              legacyIdentity = verified;
              clearTimeout(handshakeTimer);
              releasePendingLegacy(socket);

              /**
               * The legacy history route cannot carry a bearer token. The ack
               * gives the client a short-lived, userId-bound token it can send as
               * `x-legacy-token`; the gateway verifies the signature before it
               * uses the id to query this player's settled bets.
               */
              const viewToken = mintLegacyViewToken(env.JWT_ACCESS_SECRET, verified.userId, verified.sessionId);
              socket.data.legacyViewToken = viewToken;
              if (typeof ack === "function") ack({ ok: true, viewToken });
            })
            .catch((err) => {
              log.error({ err, socketId: socket.id }, "legacy enterRoom failed");
              if (typeof ack === "function") ack({ ok: false, reason: "authentication failed" });
            });
        },
      );

      socket.on(AVIATOR_CLIENT_EVENTS.playBet, (raw: unknown) => {
        if (!legacyAllowed()) return;
        if (!legacyIdentity) {
          socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "not authenticated" });
          return;
        }
        const id = legacyIdentity;
        void requireLive(id).then((ok) => {
          if (ok) void aviator.playBet(socket, id, raw);
        });
      });

      socket.on(AVIATOR_CLIENT_EVENTS.cashOut, (raw: unknown) => {
        if (!legacyAllowed()) return;
        if (!legacyIdentity) {
          socket.emit(AVIATOR_SERVER_EVENTS.error, { index: "f", message: "not authenticated" });
          return;
        }
        const id = legacyIdentity;
        void requireLive(id).then((ok) => {
          if (ok) void aviator.cashOut(socket, id, raw);
        });
      });

      return;
    }

    // ---- canonical socket: authenticated on handshake ----
    const player = identity as SocketIdentity;
    void socket.join(GAME_ROOM);
    void socket.join(`user:${player.userId}`);

    socket.emit(SERVER_EVENTS.hello, {
      userId: player.userId,
      heartbeatMs: env.HEARTBEAT_MS,
      feed: feed.all(),
    });
    socket.emit(SERVER_EVENTS.chatSnapshot, { messages: [...chatHistory] });

    // An authoritative snapshot for this player, sent on every connect and every
    // reconnect. A dependency outage must not break the socket: the feed, chat
    // and error paths still work, and the REST poll can fill in what is missing.
    void (async () => {
      try {
        const snapshot = await game.getSnapshot?.(player.userId);
        if (!snapshot) return;
        let balance = snapshot.balance;
        if (balance === undefined) {
          const res = await fetchImpl(`${env.WALLET_URL}/internal/wallet/balances/${encodeURIComponent(player.userId)}`, {
            headers: { "x-service-token": walletServiceToken(env) },
            signal: AbortSignal.timeout(3000),
          });
          if (res.ok) {
            const body = (await res.json()) as { data?: { balance?: string } };
            if (typeof body.data?.balance === "string") balance = body.data.balance;
          }
        }
        socket.emit(SERVER_EVENTS.roundSnapshot, { ...snapshot, balance });
      } catch (err) {
        log.warn({ err }, "round snapshot hydration failed");
      }
    })();

    socket.on(CLIENT_EVENTS.pingCheck, (_payload: unknown, ack?: (r: unknown) => void) => {
      lastSeen.at = now();
      if (typeof ack === "function") ack({ ok: true, at: now() });
    });

    // ---- client intents ----
    socket.on(CLIENT_EVENTS.betPlace, (raw: unknown, ack?: Ack) => {
      if (!withinBudget(ack)) return;
      void requireLive(player, ack).then((ok) => {
        if (ok) void placeBet(player, raw, ack);
      });
    });
    socket.on(CLIENT_EVENTS.betCashout, (raw: unknown, ack?: Ack) => {
      if (!withinBudget(ack)) return;
      void requireLive(player, ack).then((ok) => {
        if (ok) void betTransition(player, raw, ack, "cashout");
      });
    });
    socket.on(CLIENT_EVENTS.betCancel, (raw: unknown, ack?: Ack) => {
      if (!withinBudget(ack)) return;
      void requireLive(player, ack).then((ok) => {
        if (ok) void betTransition(player, raw, ack, "cancel");
      });
    });

    socket.on(CLIENT_EVENTS.chatSend, (raw: unknown) => {
      if (!withinBudget()) return;
      void requireLive(player).then((ok) => {
        if (!ok) return;
        const p = (raw ?? {}) as { message?: unknown };
        const text = typeof p.message === "string" ? p.message.trim().slice(0, 200) : "";
        if (!text) return;
        const entry = { username: anonFor(player.userId), text, at: now() };
        chatHistory.push(entry);
        if (chatHistory.length > CHAT_MAX) chatHistory.splice(0, chatHistory.length - CHAT_MAX);
        io.to(GAME_ROOM).emit(SERVER_EVENTS.chatMessage, entry);
      });
    });

    /**
     * Follow the poker table's room.
     *
     * Table state fans out to `poker:{tableId}`; a socket only receives it
     * after asking for that table, so a player on the crash screen is not
     * sent frames for a game they are not watching.
     *
     * Charged to the connection budget like every other client intent: a join
     * is cheap, but it is also the one intent that *accumulates* state -- each
     * distinct tableId leaves this socket in another room -- so an uncharged
     * handler would be the hole the budget exists to close. The previous
     * table's room is left first, which also matches the product: the table is
     * a singleton and a screen follows one of it, so a socket needs at most
     * one room however many ids it is sent.
     */
    socket.on(CLIENT_EVENTS.pokerJoin, (raw: unknown, ack?: Ack) => {
      lastSeen.at = now();
      if (!withinBudget(ack)) return;
      void requireLive(player, ack).then((ok) => {
        if (!ok) return;
        const p = (raw ?? {}) as { tableId?: unknown };
        if (typeof p.tableId !== "string" || p.tableId.length === 0 || p.tableId.length > 64) {
          if (typeof ack === "function") {
            ack({ ok: false, reason: "tableId required", code: ERROR_CODES.VALIDATION_ERROR });
          }
          return;
        }
        if (followedTable && followedTable !== p.tableId) {
          void socket.leave(`poker:${followedTable}`);
        }
        followedTable = p.tableId;
        void socket.join(`poker:${p.tableId}`);
        if (typeof ack === "function") ack({ ok: true });
      });
    });

    async function placeBet(id: SocketIdentity, raw: unknown, ack?: Ack): Promise<void> {
      const p = (raw ?? {}) as { roundId?: string; amount?: string; autoCashout?: string; idempotencyKey?: string };
      // validate before spending an outbound call: a hostile payload must not be
      // able to occupy the handler or generate game traffic
      if (typeof p.roundId !== "string" || p.roundId.length === 0 || p.roundId.length > 64) {
        return reject(id, "roundId required", ERROR_CODES.VALIDATION_ERROR, ack);
      }
      if (!isValidAmount(p.amount, env.MAX_BET_AMOUNT)) {
        return reject(id, "invalid bet amount", ERROR_CODES.VALIDATION_ERROR, ack);
      }
      if (p.autoCashout !== undefined && !isValidAmount(p.autoCashout, env.MAX_BET_AMOUNT)) {
        return reject(id, "invalid autoCashout", ERROR_CODES.VALIDATION_ERROR, ack);
      }
      // the idempotency key must come from the client: it is what makes a
      // double-tap or a reconnect-retry safe rather than a second bet
      if (typeof p.idempotencyKey !== "string" || p.idempotencyKey.length < 8 || p.idempotencyKey.length > 120) {
        return reject(id, "idempotencyKey required", ERROR_CODES.VALIDATION_ERROR, ack);
      }

      /**
       * Responsible gaming, before anything is spent.
       *
       * The gateway's preHandler is the documented single entry point for this control,
       * and that assumption is what let this gap exist: a WebSocket upgrade is not a
       * request that reaches a hook, so socket bets -- the path the web client actually
       * uses -- were never checked. Enforcement belongs here for the same reason it
       * belongs in the gateway: one place per entry point, so no intent can skip it.
       *
       * Fails closed, like the gateway. If the RG service cannot be reached the bet is
       * refused, because the alternative is a dependency outage silently switching off
       * every player protection at the exact moment the money is moving.
       */
      const checkRg = opts.checkResponsibleGaming ?? checkResponsibleGaming;
      const verdict = await checkRg({
        url: env.RESPONSIBLE_GAMING_URL,
        serviceToken: env.SERVICE_TOKEN,
        userId: id.userId,
        method: "POST",
        path: "/v1/games/instant/bets",
      });
      if (!verdict.allowed) {
        log.warn({ userId: id.userId, code: verdict.code }, "bet refused by a responsible gaming control");
        io.to(`user:${id.userId}`).emit(SERVER_EVENTS.notificationResponsibleGaming, {
          id: id.userId,
          type: String(verdict.code ?? "responsible_gambling"),
          note: verdict.message ?? "bet refused by a responsible gaming control",
          at: now(),
        });
        return reject(id, verdict.message ?? "blocked by a responsible gaming control", verdict.code ?? "BLOCKED", ack);
      }

      try {
        const result = await game.placeBet({
          userId: id.userId,
          roundId: p.roundId,
          amount: p.amount,
          autoCashout: p.autoCashout,
          idempotencyKey: p.idempotencyKey,
        });
        if (result.ok) {
          io.to(`user:${id.userId}`).emit(SERVER_EVENTS.betAccepted, {
            betId: result.betId,
            amount: result.amount,
            balance: result.balance,
          });
          io.to(`user:${id.userId}`).emit(SERVER_EVENTS.notificationBetAccepted, {
            id: result.betId,
            betId: result.betId,
            amount: result.amount,
            at: now(),
          });
          if (typeof ack === "function") ack({ ok: true, betId: result.betId });
        } else {
          io.to(`user:${id.userId}`).emit(SERVER_EVENTS.notificationBetRejected, {
            id: String(id.userId),
            betId: "",
            reason: result.reason,
            code: result.code ?? ERROR_CODES.VALIDATION_ERROR,
            at: now(),
          });
          reject(id, result.reason, result.code ?? ERROR_CODES.VALIDATION_ERROR, ack);
        }
      } catch (err) {
        log.error({ err, userId: id.userId }, "bet:place failed");
        reject(id, "could not place bet", ERROR_CODES.SERVICE_UNAVAILABLE, ack);
      }
    }

    async function betTransition(
      id: SocketIdentity,
      raw: unknown,
      ack: Ack | undefined,
      kind: "cashout" | "cancel",
    ): Promise<void> {
      const p = (raw ?? {}) as { betId?: string };
      if (!isValidBetId(p.betId)) {
        return reject(id, "invalid betId", ERROR_CODES.VALIDATION_ERROR, ack);
      }
      try {
        const result =
          kind === "cashout"
            ? await game.cashoutBet({ betId: p.betId, userId: id.userId })
            : await game.cancelBet({ betId: p.betId, userId: id.userId });
        // A refused cash-out/cancel is a failure, not a quiet no-op. Without this
        // branch the socket still acked `{ ok: true }` after the game refused a late
        // cash-out (round already crashed), so the player was told the payout worked
        // while their stake was lost. `placeBet` already reports refusals this way.
        if (!result.ok) {
          return reject(id, result.reason, result.code ?? ERROR_CODES.VALIDATION_ERROR, ack);
        }
        if (kind === "cashout" && !result.replay) {
          /**
           * Only announce a settlement that happened *now*.
           *
           * A duplicate cash-out is a successful request that settled nothing, so pushing
           * the frame again tells the player their balance went up twice. The game's
           * event stream already publishes `bet.settled` once; this frame is the same
           * fact aimed at the client, and it has to be de-duplicated the same way.
           *
           * The ack still succeeds either way -- the player's bet *is* cashed out -- so a
           * retry gets its answer without a second notification.
           */
          io.to(`user:${id.userId}`).emit(SERVER_EVENTS.betCashedOut, {
            betId: result.betId,
            payout: result.amount,
            balance: result.balance,
          });
          io.to(`user:${id.userId}`).emit(SERVER_EVENTS.notificationBetCashedOut, {
            id: result.betId,
            betId: result.betId,
            payout: result.amount,
            balance: result.balance,
            at: now(),
          });
        }
        if (typeof ack === "function") ack({ ok: true });
      } catch (err) {
        log.error({ err, userId: id.userId, kind }, "bet transition failed");
        io.to(`user:${id.userId}`).emit(SERVER_EVENTS.notificationBetRejected, {
          id: p.betId ?? String(id.userId),
          betId: p.betId ?? "",
          reason: "request failed",
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          at: now(),
        });
        reject(id, "request failed", ERROR_CODES.SERVICE_UNAVAILABLE, ack);
      }
    }
  });

  function reject(id: SocketIdentity, reason: string, code: string, ack?: Ack): void {
    io.to(`user:${id.userId}`).emit(SERVER_EVENTS.betRejected, { reason, code });
    if (typeof ack === "function") ack({ ok: false, reason, code });
  }

  // ---- internal event fan-out ----
  // round.tick rides the Redis *channel* (high frequency, not durable) exactly
  // as the spec directs; the rest are stream events.
  //
  // Production replicas share one consumer group so each internal event is
  // handled once. Test runs start several independent gateways against the same
  // Redis; if they shared the production group they would steal one another's
  // events and a socket could wait forever for a frame another instance had
  // already ACKed. A per-instance group in test mode keeps those runs isolated.
  const eventGroup = env.NODE_ENV === "test" ? `realtime-test-${randomUUID()}` : "realtime";
  const stops: Array<() => Promise<void>> = [];

  void eventBus.subscribeChannel("round.tick", (message) => {
    io.to(GAME_ROOM).emit(SERVER_EVENTS.roundTick, message);
    aviator.onTick(message as Record<string, unknown>);
  }).then((stop) => stops.push(stop)).catch((err) => log.error({ err }, "round.tick channel subscribe failed"));

  void eventBus
    .subscribe(
      async (envelope: EventEnvelope & { type: InternalEventType }) => {
        const p = envelope.payload as Record<string, unknown>;
        switch (envelope.type) {
          case "round.waiting":
            io.to(GAME_ROOM).emit(SERVER_EVENTS.roundWaiting, {
              roundId: p.roundId,
              serverSeedHash: p.serverSeedHash,
              startsAt: p.startsAt,
            });
            aviator.onRoundWaiting(p);
            break;
          case "round.started":
            io.to(GAME_ROOM).emit(SERVER_EVENTS.roundStart, { roundId: p.roundId, startedAt: p.startedAt });
            aviator.onRoundStarted(p);
            break;
          case "round.crashed":
            io.to(GAME_ROOM).emit(SERVER_EVENTS.roundCrash, {
              roundId: p.roundId,
              crashPoint: p.crashPoint,
              ...(p.serverSeed ? { serverSeed: p.serverSeed } : {}),
              ...(p.clientSeed ? { clientSeed: p.clientSeed } : {}),
              ...(p.nonce !== undefined ? { nonce: Number(p.nonce) } : {}),
            });
            aviator.onCrash(p);
            io.to(GAME_ROOM).emit(SERVER_EVENTS.notificationRoundCrashed, {
              id: String(p.roundId ?? ""),
              roundId: p.roundId,
              crashPoint: p.crashPoint,
              at: now(),
            });
            break;
          case "bet.placed": {
            const entry: FeedEntry = {
              username: anonFor(String(p.userId ?? "")),
              amount: String(p.amount ?? "0"),
              game: String(p.game ?? "crash"),
              at: now(),
            };
            feed.push(entry);
            io.to(GAME_ROOM).emit(SERVER_EVENTS.feedAllBets, entry);
            aviator.onBetPlaced(p);
            break;
          }
          case "bet.settled": {
            if (!rememberSettledFeed(String(p.betId ?? ""))) break;
            const payout = String(p.payout ?? "0");
            const entry: FeedEntry = {
              username: anonFor(String(p.userId ?? "")),
              amount: String(p.amount ?? "0"),
              multiplier: p.multiplier != null ? String(p.multiplier) : undefined,
              payout,
              game: String(p.game ?? "crash"),
              at: now(),
            };
            feed.push(entry);
            io.to(GAME_ROOM).emit(SERVER_EVENTS.feedAllBets, entry);
            // spec: live wins is only settled bets with payout > 0
            if (Number(payout) > 0) {
              io.to(GAME_ROOM).emit(SERVER_EVENTS.feedLiveWins, {
                username: entry.username,
                game: entry.game,
                payout: entry.payout,
                multiplier: entry.multiplier,
              });
            }
            aviator.onBetSettled(p);
            break;
          }
          case "wallet.updated":
            aviator.onWalletUpdated(p);
            io.to(`user:${String(p.userId)}`).emit(SERVER_EVENTS.walletUpdate, { balance: p.balance });
            io.to(`user:${String(p.userId)}`).emit(SERVER_EVENTS.notificationWalletUpdate, {
              id: String(p.userId),
              balance: p.balance,
              direction:
                p.direction === "credit" || p.direction === "debit" || p.direction === "update"
                  ? p.direction
                  : "update",
              amount: typeof p.amount === "string" ? p.amount : "0",
              ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
              ...(typeof p.bonus === "string" ? { bonus: p.bonus } : {}),
              at: now(),
            });
            break;
          case "poker.table":
            // spectator shape only: a room frame reaches every member equally,
            // so it can never carry anyone's hole cards
            io.to(`poker:${String(p.tableId)}`).emit(SERVER_EVENTS.pokerTable, p.view);
            break;
          case "poker.hand":
            // the per-seat frame that does carry hole cards, addressed to the
            // seat's own room
            io.to(`user:${String(p.userId)}`).emit(SERVER_EVENTS.pokerHand, {
              tableId: p.tableId,
              view: p.view,
            });
            break;
          case "session.revoked": {
            // Auth publishes this on logout-all, suspension and password reset.
            // A socket is a live authenticated session too: leaving it connected
            // after revocation let a suspended player keep reading the feed and
            // betting until the JWT expired.
            const userId = String(p.userId ?? "");
            if (!userId) break;
            // Only the exact revoked sid is poisoned. A permanent user-level
            // block would also refuse a legitimate new login after an unban.
            if (typeof p.sid === "string") revokedSessions.add(p.sid);
            // The room covers canonical and legacy sockets on every replica via
            // the Redis adapter; notify first so the client can show a logout.
            const room = `user:${userId}`;
            io.to(room).emit(SERVER_EVENTS.sessionRevoked, {});
            io.to(room).disconnectSockets(true);
            break;
          }
          default:
            break;
        }
      },
      ["round.waiting", "round.started", "round.crashed", "bet.placed", "bet.settled", "wallet.updated", "session.revoked", "poker.table", "poker.hand"],
      {
        group: eventGroup,
        consumer: `realtime-${now()}`,
        /**
         * The bus pump reads these streams in sequence on one connection,
         * blocking `blockMs` on each empty one, so fan-out latency is bounded
         * by (position in list) x blockMs -- worst case the whole cycle.
         * At the bus default of 5000ms that is ~35s for the last stream:
         * measured at 25.2s end-to-end against a real Redis by
         * tests/integration/poker-socket.test.ts, which is a poker frame
         * arriving after the turn it decides. 250ms bounds one full cycle of
         * all nine streams at ~2.25s, for 36 idle XREADGROUPs/s against Redis.
         * Chat and round.tick ride Pub/Sub channels and never see this path;
         * services with one or two streams keep the default, where a full
         * cycle costs one or two blocks.
         */
        blockMs: 250,
      },
    )
    .then((stop) => stops.push(stop))
    .catch((err) => log.error({ err }, "stream subscribe failed"));

  return {
    io,
    feed,
    aviator,
    connectionCount: () => io.engine.clientsCount,
    pendingLegacyCount: () => pendingLegacyCount,
    stopSubscriptions: async () => {
      await Promise.allSettled(stops.map((s) => s()));
    },
    shutdown: async () => {
      aviator.close();
      // Tell connected clients this node is draining before their socket is
      // closed. Without this frame the web client waits for the close event,
      // leaving the last round and the player's bets on screen until the
      // manager reconnects. It is a connectivity hint, never a game outcome.
      io.emit(SERVER_EVENTS.serverReconnect, {});
      await Promise.allSettled(stops.map((s) => s()));
      await new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}

type Ack = (response: unknown) => void;

/**
 * Attach the Redis adapter so multiple gateway instances share rooms.
 * Without it every instance only knows its own sockets, and a client connected
 * to instance B would miss events fanned out from instance A.
 */
export function attachRedisAdapter(io: Server, env: RealtimeEnv): { pub: Redis; sub: Redis } {
  const pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
  const sub = pub.duplicate();
  io.adapter(createAdapter(pub, sub));
  return { pub, sub };
}

export { HttpGameClient };
export function makeToken(secret: string, userId: string, ttlSeconds = 3600): string {
  return jwt.sign({ sub: userId, type: "access", role: "player", sid: userId }, secret, {
    algorithm: "HS256",
    issuer: "gp-auth",
    expiresIn: ttlSeconds,
  });
}

/** 15 minutes: long enough for a legacy session's history calls, short enough to bound replay. */
export const LEGACY_VIEW_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Scoped history-view credential for the legacy Aviator client. It carries the
 * authenticated userId, a distinct `type` and the live session id, so the
 * gateway can accept it on `/api/my-info` without treating it as a full player
 * access token -- and can revoke it immediately with `session:<sid>` instead of
 * letting it live out its full 15-minute TTL after logout.
 */
export function mintLegacyViewToken(
  secret: string,
  userId: string,
  sessionId: string,
  ttlSeconds = LEGACY_VIEW_TOKEN_TTL_SECONDS,
): string {
  return jwt.sign({ sub: userId, sid: sessionId, type: LEGACY_VIEW_TOKEN_TYPE }, secret, {
    algorithm: "HS256",
    issuer: "gp-auth",
    expiresIn: ttlSeconds,
  });
}
export type { Socket };
