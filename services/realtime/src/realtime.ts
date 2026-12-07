import type { Server as HttpServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { Server, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import Redis from "ioredis";
import jwt from "jsonwebtoken";

import { ERROR_CODES, LEGACY_VIEW_TOKEN_TYPE, type InternalEventType, type RoundSnapshotPayload } from "@gp/shared-types";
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
import { createRealtimeMetrics, type RealtimeMetrics } from "./metrics.js";
import {
  PROTOCOL_EVENT,
  ReqIdCache,
  buildCrashFrame,
  buildSnapshotFrame,
  deriveIdempotencyKey,
  isUuidV4,
  parseClientFrame,
  serverFrame,
  type ParsedClientFrame,
  type ProtocolReply,
  type ProtocolServerFrame,
} from "./protocol.js";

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
  /** Shared metrics registry; tests can inject one and assert per-node deltas. */
  metrics?: RealtimeMetrics;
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

/** Best-effort correlation id for malformed frames that still deserve an answer. */
function protocolReqId(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as { reqId?: unknown; data?: unknown };
  const data = typeof record.data === "object" && record.data !== null
    ? (record.data as { reqId?: unknown })
    : undefined;
  const value = record.reqId ?? data?.reqId;
  return typeof value === "string" && value.length > 0 && value.length <= 128 ? value : undefined;
}

/** Identity verified by the gateway before it dialled this service. */
function gatewayUserId(headers: Record<string, unknown>): string | undefined {
  const value = headers["x-gateway-user-id"];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** PDF `bettingEndsAt` / `flightStart` are epoch milliseconds. */
function epochMs(value: unknown): unknown {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return value;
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
  const metrics = opts.metrics ?? createRealtimeMetrics();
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

  /** Gauge is derived from Socket.io's room membership, never incremented by hand. */
  const syncRoomGauge = (): void => {
    metrics.activeSockets(GAME_ROOM, io.sockets.adapter.rooms.get(GAME_ROOM)?.size ?? 0);
  };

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
    const headers = socket.handshake.headers as Record<string, unknown>;
    const verifiedGatewayId = gatewayUserId(headers);
    const gatewayToken = tokenFromGatewayHeader(headers);
    // The gateway authenticated the upgrade before dialling us. Its header wins
    // over any token in the Socket.IO packet, which the raw relay cannot vet.
    const token = gatewayToken
      ?? socket.handshake.auth?.token
      ?? socket.handshake.query?.token;
    // The marker, not the presence of a token, decides which protocol this
    // socket speaks. A legacy client that echoes a token in its handshake still
    // authenticates with `enterRoom`, like the original app does. The gateway
    // never attaches its auth headers to a legacy upgrade, so their presence
    // with `aviator=1` means someone tried to downgrade a canonical socket.
    if (socket.handshake.query?.aviator === "1") {
      if (gatewayToken || verifiedGatewayId) {
        return next(Object.assign(new Error("legacy marker on authenticated socket"), {
          data: { code: ERROR_CODES.UNAUTHORIZED },
        }));
      }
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
    if (verifiedGatewayId && verifiedGatewayId !== verdict.identity.userId) {
      log.warn({ socketId: socket.id, verifiedGatewayId, tokenUserId: verdict.identity.userId }, "refusing socket: identity mismatch");
      return next(Object.assign(new Error("identity mismatch"), { data: { code: ERROR_CODES.UNAUTHORIZED } }));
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
    metrics.socketOpened();
    syncRoomGauge();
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
      syncRoomGauge();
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
    const withinBudget = (ack?: Ack, socketOnly = false): boolean => {
      if (budget.take()) return true;
      /**
       * Refused on the channel the client already handles, not a new event name.
       *
       * Emitting an undeclared `server:error` would leave the web client with a frame it
       * does not subscribe to, so the player would see nothing at all when they tripped
       * the ceiling -- silence is a bad way to say "slow down". A protocol refusal is
       * answered on the originating socket only: broadcasting `bet:rejected` to every
       * sibling socket of this user would blame a panel that sent nothing.
       */
      const reason = "too many requests on this connection";
      const payload = { reason, code: ERROR_CODES.RATE_LIMITED };
      if (socketOnly) socket.emit(SERVER_EVENTS.betRejected, payload);
      else io.to(`user:${avatar}`).emit(SERVER_EVENTS.betRejected, payload);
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
    syncRoomGauge();
    void socket.join(`user:${player.userId}`);

    socket.emit(SERVER_EVENTS.hello, {
      userId: player.userId,
      heartbeatMs: env.HEARTBEAT_MS,
      feed: feed.all(),
    });
    socket.emit(SERVER_EVENTS.chatSnapshot, { messages: [...chatHistory] });

    /**
     * Additive JSON-envelope dialect. It is registered only on this canonical,
     * handshake-authenticated socket: a legacy `aviator=1` socket returns above
     * before any of this code runs, so the old client contract stays untouched.
     */
    const protocolCache = new ReqIdCache<ProtocolReply>();

    const sendProtocolFrames = (frames: ProtocolServerFrame[], ack?: (r: unknown) => void): unknown => {
      for (const frame of frames) socket.emit(PROTOCOL_EVENT, frame);
      const last = frames[frames.length - 1];
      // The frame already carries both the PDF top-level fields and the
      // canonical nested `data`; spreading `data` again here would overwrite a
      // PDF alias (for example snapshot `balance` is an object at the top level
      // but a decimal string under `data`).
      const payload: unknown = last ?? { ok: true };
      if (typeof ack === "function") ack(payload);
      return payload;
    };

    const loadSnapshot = async (): Promise<{ snapshot: RoundSnapshotPayload | null; balance?: string }> => {
      const snapshot = (await game.getSnapshot?.(player.userId)) ?? null;
      let balance = snapshot?.balance;
      if (balance === undefined) {
        // Only the socket's own authenticated user id is used for this private
        // read; never emit the result to the shared game room. An idle round
        // still needs the player's balance in a full snapshot. A Wallet outage
        // degrades the frame to `balance: "0"` rather than losing the snapshot.
        try {
          const res = await fetchImpl(
            `${env.WALLET_URL}/internal/wallet/balances/${encodeURIComponent(player.userId)}`,
            {
              headers: { "x-service-token": walletServiceToken(env) },
              signal: AbortSignal.timeout(3000),
            },
          );
          if (res.ok) {
            const body = (await res.json()) as { data?: { balance?: string } };
            if (typeof body.data?.balance === "string") balance = body.data.balance;
          }
        } catch (err) {
          log.warn({ err, userId: player.userId }, "wallet balance hydration failed");
        }
      }
      return { snapshot, balance };
    };

    // An authoritative snapshot for this player, sent on every connect and every
    // reconnect. A dependency outage must not break the socket: the feed, chat
    // and error paths still work, and the REST poll can fill in what is missing.
    void (async () => {
      try {
        const { snapshot, balance } = await loadSnapshot();
        if (snapshot) socket.emit(SERVER_EVENTS.roundSnapshot, { ...snapshot, balance });
        // No live round is still a full snapshot. Without this frame a client
        // that reconnects between rounds has no protocol-level state at all.
        socket.emit(PROTOCOL_EVENT, buildSnapshotFrame(snapshot, balance, now()));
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

    /**
     * ---- additive JSON envelope transport ----
     *
     * The `protocol` event carries a versioned envelope on the *same*
     * authenticated socket. Every money action still goes through `placeBet` /
     * `betTransition` above, so the game service remains the only authority for
     * balances and outcomes. Repeating a `reqId` replays the stored answer to
     * that socket instead of placing a second bet; the cache is bounded and
     * keyed by user + socket + reqId.
     */
    socket.on(PROTOCOL_EVENT, (raw: unknown, ack?: (r: unknown) => void) => {
      lastSeen.at = now();
      const reqId = protocolReqId(raw);
      if (!withinBudget(undefined, true)) {
        sendProtocolFrames(
          [serverFrame("error", { reason: "too many requests on this connection", code: ERROR_CODES.RATE_LIMITED }, reqId, false)],
          ack,
        );
        return;
      }
      const parsed = parseClientFrame(raw);
      if (!parsed.ok) {
        sendProtocolFrames([serverFrame("error", { reason: parsed.message, code: parsed.code }, reqId, false)], ack);
        return;
      }
      void requireLive(player).then((ok) => {
        if (ok) void handleProtocolFrame(parsed, ack);
      });
    });

    async function handleProtocolFrame(frame: ParsedClientFrame, ack?: (r: unknown) => void): Promise<void> {
      if (!frame.ok) return;
      const reqId = frame.reqId;
      if (reqId) {
        const cached = protocolCache.get(player.userId, socket.id, reqId);
        if (cached) {
          // Wait for an in-flight twin, then replay *only* to this socket. No
          // second call to the game service is made for a repeated reqId.
          void cached.done.then(() => {
            for (const stored of cached.frames) socket.emit(PROTOCOL_EVENT, stored);
            if (typeof ack === "function") ack(cached.ack);
          });
          return;
        }
      }

      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const entry: ProtocolReply = { frames: [], ack: { ok: true }, done };
      if (reqId) protocolCache.set(player.userId, socket.id, reqId, entry);
      // No answer reached the client. Remove the placeholder so a retry is not
      // handed a cached `{ ok: true }` for a request that never completed.
      const abandon = (): void => {
        if (reqId) protocolCache.delete(player.userId, socket.id, reqId);
        finish();
      };

      const respond = (frames: ProtocolServerFrame[]): void => {
        entry.frames = frames;
        entry.ack = sendProtocolFrames(frames, ack);
        finish();
      };

      try {
        const p = frame.data;
        switch (frame.t) {
          case "ping":
            respond([
              serverFrame(
                "pong",
                {
                  at: now(),
                  ts: typeof p.ts === "number" ? p.ts : now(),
                  serverTime: now(),
                },
                reqId,
                true,
              ),
            ]);
            return;
          case "snapshot": {
            // Never replay a cached frame: balance, round status and the player's
            // bets can all change during a long-lived socket.
            const { snapshot, balance } = await loadSnapshot();
            respond([{ ...buildSnapshotFrame(snapshot, balance, now()), ...(reqId ? { reqId } : {}) }]);
            return;
          }
          case "bet": {
            const roundId = typeof p.roundId === "string" ? p.roundId : "";
            const amount = typeof p.amount === "string" ? p.amount : "";
            const autoCashout = typeof p.autoCashout === "string" ? p.autoCashout : undefined;
            const clientKey = p.idempotencyKey ?? p.key;
            // Distinct bets must never share a deterministic fallback. Every
            // money frame therefore needs either a reqId or an explicit key;
            // the latter is the only value forwarded verbatim when it is UUIDv4.
            if (!reqId && !isUuidV4(clientKey)) {
              respond([
                serverFrame(
                  "bet_err",
                  { reason: "reqId or a UUID idempotencyKey is required", code: ERROR_CODES.VALIDATION_ERROR },
                  reqId,
                  false,
                ),
              ]);
              return;
            }
            // A non-UUID reqId is a correlation id, never a money idempotency key.
            const idempotencyKey = deriveIdempotencyKey({
              userId: player.userId,
              reqId,
              clientKey: p.idempotencyKey ?? p.key,
              roundId,
              amount,
              autoCashout,
            });
            await placeBet(
              player,
              {
                roundId,
                amount,
                ...(autoCashout ? { autoCashout } : {}),
                idempotencyKey,
                ...(p.panel === "s" || p.panel === "f" ? { panel: p.panel } : {}),
              },
              (result) => {
                const r = result as { ok?: boolean; betId?: string; reason?: string; code?: string; amount?: string };
                respond(
                  r.ok === true
                    ? [
                        serverFrame(
                          "bet_ok",
                          { betId: r.betId, amount: r.amount ?? amount, panel: p.panel, roundId },
                          reqId,
                          true,
                        ),
                      ]
                    : [
                        serverFrame(
                          "bet_err",
                          {
                            reason: r.reason ?? "bet rejected",
                            message: r.reason ?? "bet rejected",
                            code: r.code ?? ERROR_CODES.VALIDATION_ERROR,
                          },
                          reqId,
                          false,
                        ),
                      ],
                );
              },
            );
            return;
          }
          case "cashout":
          case "cancel_bet": {
            const betId = typeof p.betId === "string" ? p.betId : "";
            await betTransition(player, { betId }, (result) => {
              const r = result as {
                ok?: boolean;
                reason?: string;
                code?: string;
                balance?: string;
                multiplier?: string;
                amount?: string;
              };
              respond(
                r.ok === true
                  ? [
                      serverFrame(
                        frame.t === "cashout" ? "cashout_ok" : "cancel_ok",
                        {
                          betId,
                          ...(r.balance ? { balance: r.balance } : {}),
                          ...(r.multiplier ? { multiplier: r.multiplier, mult: r.multiplier } : {}),
                          ...(frame.t === "cashout" && r.amount ? { payout: r.amount } : {}),
                        },
                        reqId,
                        true,
                      ),
                    ]
                  : [
                      serverFrame(
                        frame.t === "cashout" ? "cashout_err" : "cancel_err",
                        {
                          betId,
                          reason: r.reason ?? "request refused",
                          message: r.reason ?? "request refused",
                          code: r.code ?? ERROR_CODES.VALIDATION_ERROR,
                        },
                        reqId,
                        false,
                      ),
                    ],
              );
            }, frame.t === "cashout" ? "cashout" : "cancel");
            return;
          }
          case "auto_start":
          case "auto_stop": {
            /**
             * Auto-session routes are owned by the Game service and may not be
             * deployed yet. When the GameClient does not expose them, stay
             * silent so the web bridge times out and falls back to REST rather
             * than reporting a session failure the player did not cause.
             */
            if (frame.t === "auto_start" && !game.startAutoSession) {
              abandon();
              return;
            }
            if (frame.t === "auto_stop" && !game.stopAutoSession) {
              abandon();
              return;
            }
            if (frame.t === "auto_start") {
              // Pass the PDF rule names through unchanged. The Game service
              // accepts both this spelling and the canonical snake_case form;
              // translating here would pick a side for a concurrent deploy.
              const stopRules: Record<string, string> = {};
              if (typeof p.stopRules === "object" && p.stopRules !== null && !Array.isArray(p.stopRules)) {
                for (const [key, value] of Object.entries(p.stopRules)) {
                  if (typeof value === "string") stopRules[key] = value;
                }
              }
              const result = await game.startAutoSession!({
                userId: player.userId,
                panel: typeof p.panel === "string" ? p.panel : "f",
                amount: typeof p.amount === "string" ? p.amount : "",
                ...(typeof p.autoCashout === "string" ? { autoCashout: p.autoCashout } : {}),
                rounds: Number.isFinite(Number(p.rounds)) ? Number(p.rounds) : 0,
                stopRules,
              });
              if (result === null) {
                abandon();
                return;
              }
              respond(
                result.ok
                  ? [serverFrame("auto_start", { session: result.session }, reqId, true)]
                  : [serverFrame("auto_err", { reason: result.reason, code: result.code }, reqId, false)],
              );
            } else {
              const session = typeof p.id === "string" ? p.id : typeof p.sessionId === "string" ? p.sessionId : "";
              const result = await game.stopAutoSession!({
                userId: player.userId,
                panel: typeof p.panel === "string" ? p.panel : "f",
                sessionId: session,
              });
              if (result === null) {
                abandon();
                return;
              }
              respond(
                result.ok
                  ? [serverFrame("auto_stop", {}, reqId, true)]
                  : [serverFrame("auto_err", { reason: result.reason, code: result.code }, reqId, false)],
              );
            }
            return;
          }
          default:
            respond([serverFrame("error", { reason: "unsupported protocol frame", code: ERROR_CODES.VALIDATION_ERROR }, reqId, false)]);
        }
      } catch (err) {
        log.error({ err, userId: player.userId, type: frame.t }, "protocol frame failed");
        respond([serverFrame("error", { reason: "request failed", code: ERROR_CODES.SERVICE_UNAVAILABLE }, reqId, false)]);
      }
    }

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
      const p = (raw ?? {}) as { roundId?: string; amount?: string; autoCashout?: string; idempotencyKey?: string; panel?: string };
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
          // Only a real panel id is forwarded; anything else stays on the
          // legacy default instead of poisoning the game's enum.
          ...(p.panel === "s" || p.panel === "f" ? { panel: p.panel } : {}),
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
        if (typeof ack === "function") {
          // Carry the settled values in the acknowledgement as well. The
          // canonical client only reads `ok`, while the additive envelope
          // needs the payout and multiplier for a PDF-style `cashout_ok`.
          ack({
            ok: true,
            betId: result.betId,
            amount: result.amount,
            balance: result.balance,
            ...(result.multiplier !== undefined ? { multiplier: result.multiplier } : {}),
          });
        }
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
    const tick = message as Record<string, unknown>;
    io.to(GAME_ROOM).emit(
      PROTOCOL_EVENT,
      serverFrame("tick", {
        roundId: tick.roundId,
        multiplier: tick.multiplier,
        mult: tick.multiplier,
        elapsedMs: tick.elapsedMs,
      }),
    );
    aviator.onTick(tick);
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
            // PDF round_start means "betting opens": carry the seed commitment
            // and the time the betting window closes. The canonical
            // round:waiting event above is unchanged.
            io.to(GAME_ROOM).emit(
              PROTOCOL_EVENT,
              serverFrame("round_start", {
                roundId: p.roundId,
                serverSeedHash: p.serverSeedHash,
                seedHash: p.serverSeedHash,
                startsAt: p.startsAt,
                bettingEndsAt: epochMs(p.startsAt),
              }),
            );
            aviator.onRoundWaiting(p);
            break;
          case "round.started":
            io.to(GAME_ROOM).emit(SERVER_EVENTS.roundStart, { roundId: p.roundId, startedAt: p.startedAt });
            // The betting window closes at the instant the round starts. The
            // canonical dialect communicates that with `round:start`; the
            // envelope dialect names it explicitly.
            io.to(GAME_ROOM).emit(
              PROTOCOL_EVENT,
              serverFrame("betting_closed", {
                roundId: p.roundId,
                at: now(),
                flightStart: epochMs(p.startedAt),
              }),
            );
            aviator.onRoundStarted(p);
            break;
          case "round.crashed":
            // Outcome only. The deciding seed tuple is withheld until the
            // round.revealed event, which is emitted after every bet settles.
            io.to(GAME_ROOM).emit(SERVER_EVENTS.roundCrash, {
              roundId: p.roundId,
              crashPoint: p.crashPoint,
            });
            io.to(GAME_ROOM).emit(
              PROTOCOL_EVENT,
              buildCrashFrame({ roundId: p.roundId, crashPoint: p.crashPoint }),
            );
            aviator.onCrash(p);
            io.to(GAME_ROOM).emit(SERVER_EVENTS.notificationRoundCrashed, {
              id: String(p.roundId ?? ""),
              roundId: p.roundId,
              crashPoint: p.crashPoint,
              at: now(),
            });
            break;
          case "round.revealed":
            // The complete crash frame is sent only now: crash + settlement are
            // final, so disclosing the tuple cannot leak the next round's seeded
            // outcome. Clients may treat this as the authoritative crash frame.
            io.to(GAME_ROOM).emit(PROTOCOL_EVENT, buildCrashFrame(p));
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
            io.to(GAME_ROOM).emit(
              PROTOCOL_EVENT,
              serverFrame("feed", {
                kind: "bet",
                ...entry,
                events: [{ type: "bet", user: entry.username, amount: entry.amount, at: entry.at }],
              }),
            );
            io.to(`user:${String(p.userId ?? "")}`).emit(
              PROTOCOL_EVENT,
              serverFrame(
                "bet_ok",
                {
                  betId: p.betId,
                  amount: p.amount,
                  panel: p.panel,
                  roundId: p.roundId,
                },
                undefined,
                true,
              ),
            );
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
            io.to(GAME_ROOM).emit(
              PROTOCOL_EVENT,
              serverFrame("feed", {
                kind: "settled",
                ...entry,
                events: [
                  {
                    type: "cashout",
                    user: entry.username,
                    mult: entry.multiplier,
                    payout: entry.payout,
                    at: entry.at,
                  },
                ],
              }),
            );
            io.to(`user:${String(p.userId ?? "")}`).emit(
              PROTOCOL_EVENT,
              serverFrame(
                "cashout_ok",
                {
                  betId: p.betId,
                  payout: p.payout,
                  amount: p.amount,
                  multiplier: p.multiplier,
                  mult: p.multiplier,
                },
                undefined,
                true,
              ),
            );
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
            // Balance is private: it goes to the owning user's room only, never
            // to the shared game room where the feed and ticks are broadcast.
            io.to(`user:${String(p.userId)}`).emit(
              PROTOCOL_EVENT,
              serverFrame("balance", {
                balance: p.balance,
                amount: p.balance,
                currency: "COIN",
              }),
            );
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
      ["round.waiting", "round.started", "round.crashed", "round.revealed", "bet.placed", "bet.settled", "wallet.updated", "session.revoked", "poker.table", "poker.hand"],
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
