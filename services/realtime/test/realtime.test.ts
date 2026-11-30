import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";
import type { RoundSnapshotPayload } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { verifyHandshakeToken, secondsUntilExpiry } from "../src/auth.js";
import { isValidAmount, isValidBetId, HttpGameClient, type GameClient, type BetPlaceResult } from "../src/game-client.js";
import { buildRealtime, BoundedFeed, anonFor, SERVER_EVENTS, CLIENT_EVENTS, makeToken } from "../src/realtime.js";
import { PROTOCOL_EVENT, type ProtocolServerFrame } from "../src/protocol.js";

const env: RealtimeEnv = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  HEARTBEAT_MS: 50,
  STALE_SOCKET_MS: 200,
  FEED_MAX: 5,
  MAX_BET_AMOUNT: "1000",
  LOG_LEVEL: "silent",
});

const silentLogger = {
  info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined,
};

/** Captures handlers so tests can drive the event fan-out without Redis. */
class FakeEventBus {
  streamHandler: ((e: EventEnvelope & { type: never }) => Promise<void> | void) | null = null;
  subscribed: string[] = [];
  channelHandlers = new Map<string, (m: Record<string, unknown>) => void>();
  channel: string | null = null;
  get channelHandler(): ((m: Record<string, unknown>) => void) | null {
    // The existing round.tick test drives this directly; state fan-out uses
    // its own channel and must not overwrite it.
    return this.channelHandlers.get("round.tick") ?? null;
  }

  async subscribe(handler: (e: EventEnvelope & { type: never }) => Promise<void> | void, events: string[]) {
    this.streamHandler = handler as never;
    this.subscribed = events;
    return async () => undefined;
  }
  async subscribeChannel(channel: string, handler: (m: Record<string, unknown>) => void) {
    this.channel = channel;
    this.channelHandlers.set(channel, handler);
    return async () => { this.channelHandlers.delete(channel); };
  }
  async publishChannel(channel: string, message: Record<string, unknown>) {
    this.channelHandlers.get(channel)?.(message);
  }
  async ping() { return true; }
  async close() { /* noop */ }
  asBus(): EventBus { return this as unknown as EventBus; }
}

class StubGame implements GameClient {
  calls: Array<{ kind: string; input: unknown }> = [];
  next: BetPlaceResult = { ok: true, betId: "bet_1", amount: "10", balance: "90" };
  cashoutNext: BetPlaceResult | null = null;
  throwOn: string | null = null;
  snapshot: RoundSnapshotPayload | null = null;
  snapshotCalls: string[] = [];

  async getSnapshot(userId: string): Promise<RoundSnapshotPayload | null> {
    this.snapshotCalls.push(userId);
    return this.snapshot;
  }

  async placeBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "place", input });
    if (this.throwOn === "place") throw new Error("game down");
    return this.next;
  }
  async cashoutBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cashout", input });
    if (this.throwOn === "cashout") throw new Error("game down");
    if (this.cashoutNext) return this.cashoutNext;
    return { ok: true, betId: (input as { betId: string }).betId, amount: "25", balance: "115" };
  }
  async cancelBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cancel", input });
    return { ok: true, betId: (input as { betId: string }).betId, amount: "0", balance: "100" };
  }
}

function makeHandle(
  game: GameClient = new StubGame(),
  bus = new FakeEventBus(),
  testEnv: RealtimeEnv = env,
  fetchImpl?: typeof fetch,
) {
  const http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  const handle = buildRealtime({
    env: testEnv,
    game,
    eventBus: bus.asBus(),
    logger: silentLogger,
    httpServer: http.server,
    fetchImpl,
    // the bet path is fail-closed, so this suite must say its player may play.
    // Silence is not "unrestricted", it is "no control", which refuses every bet.
    checkResponsibleGaming: async () => ({ allowed: true }),
    // A revocable token needs a live marker. makeToken uses the userId as sid,
    // mirroring the `session:<sid>` key auth maintains in Redis.
    sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice("session:".length) : null) },
  });
  return { handle, bus, game: game as StubGame, http };
}

async function listen(http: { server: HttpServer }): Promise<number> {
  await new Promise<void>((r) => http.server.listen(0, r));
  const addr = http.server.address();
  return typeof addr === "object" && addr ? addr.port : 0;
}

/**
 * Connect and return the socket *and* the already-wired greeting promise.
 *
 * The server emits `connection:ready` the moment the connection is established,
 * so a client that awaits `connect` before registering its listener misses it
 * along with the feed backfill it carries. Listeners therefore have to be
 * attached synchronously at creation time, which is the constraint this helper
 * exists to model for the real web client.
 */
function connect(port: number, token: string): Promise<{
  socket: ClientSocket;
  hello: Promise<{ userId: string; feed: unknown[] }>;
  snapshot: Promise<RoundSnapshotPayload>;
  protocol: Promise<ProtocolServerFrame>;
}> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    const hello = new Promise<{ userId: string; feed: unknown[] }>((res) => {
      socket.on(SERVER_EVENTS.hello, res);
    });
    // Listener has to exist before connect resolves: the snapshot is emitted as
    // soon as the Game/Wallet reads finish, which can beat the test's own wait.
    const snapshot = new Promise<RoundSnapshotPayload>((res) => {
      socket.once(SERVER_EVENTS.roundSnapshot, res);
    });
    const protocol = new Promise<ProtocolServerFrame>((res) => {
      socket.once(PROTOCOL_EVENT, res);
    });
    const timer = setTimeout(() => reject(new Error("connect timeout")), 4000);
    socket.on("connect", () => { clearTimeout(timer); resolve({ socket, hello, snapshot, protocol }); });
    socket.on("connect_error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function once<T = unknown>(socket: ClientSocket, event: string, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    socket.once(event, (payload: T) => { clearTimeout(timer); resolve(payload); });
  });
}

/** A tokenless legacy socket: it is only allowed through with `?aviator=1`. */
function connectLegacy(port: number): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      query: { aviator: "1" },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => reject(new Error("legacy connect timeout")), 2000);
    socket.on("connect", () => { clearTimeout(timer); resolve(socket); });
    socket.on("connect_error", (e) => { clearTimeout(timer); reject(e); });
  });
}

/** A canonical socket carrying the headers the gateway would attach. */
function connectWithGatewayHeaders(
  port: number,
  token: string,
  headers: Record<string, string>,
  query: Record<string, string> = {},
): Promise<{ socket: ClientSocket; hello: Promise<{ userId: string }> }> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      extraHeaders: headers,
      query,
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    // The greeting is emitted synchronously on connect, before this promise's
    // caller resumes, so the listener has to be attached here.
    const hello = new Promise<{ userId: string }>((done) => {
      socket.once(SERVER_EVENTS.hello, done);
    });
    socket.once("connect", () => resolve({ socket, hello }));
    socket.once("connect_error", (err: Error) => { socket.disconnect(); reject(err); });
  });
}

/** Keep heartbeat churn out of tests that are about the legacy handshake itself. */
function legacyEnv(overrides: Record<string, unknown>): RealtimeEnv {
  return realtimeEnvSchema.parse({
    ...env,
    HEARTBEAT_MS: 60_000,
    STALE_SOCKET_MS: 120_000,
    ...overrides,
  });
}

describe("handshake auth", () => {
  it("accepts a valid token and binds the identity", () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1");
    const verdict = verifyHandshakeToken(token, env.JWT_ACCESS_SECRET);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.identity.userId).toBe("user-1");
  });

  it("rejects a missing token", () => {
    expect(verifyHandshakeToken(undefined, env.JWT_ACCESS_SECRET)).toEqual({ ok: false, reason: "missing" });
  });

  it("rejects a token signed with the wrong secret", () => {
    const token = makeToken("a-completely-different-secret", "user-1");
    expect(verifyHandshakeToken(token, env.JWT_ACCESS_SECRET).ok).toBe(false);
  });

  it("reports expiry distinctly so a client knows to refresh", () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1", -10);
    const verdict = verifyHandshakeToken(token, env.JWT_ACCESS_SECRET);
    expect(verdict).toEqual({ ok: false, reason: "expired" });
  });

  it("tolerates a bearer prefix", () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1");
    expect(verifyHandshakeToken(`Bearer ${token}`, env.JWT_ACCESS_SECRET).ok).toBe(true);
  });

  it("computes remaining lifetime for re-auth scheduling", () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1", 120);
    const secs = secondsUntilExpiry(token);
    expect(secs).not.toBeNull();
    expect(secs!).toBeGreaterThan(100);
    expect(secs!).toBeLessThanOrEqual(120);
  });
});

describe("gateway identity binding", () => {
  let http: { server: HttpServer };
  let handle: ReturnType<typeof buildRealtime>;
  let port: number;

  beforeEach(async () => {
    const made = makeHandle();
    http = made.http; handle = made.handle;
    port = await listen(http);
  });

  const cleanup = async (): Promise<void> => {
    await handle.shutdown();
    await new Promise((r) => http.server.close(r));
  };

  it("trusts the gateway token over a substituted socket token", async () => {
    const verified = makeToken(env.JWT_ACCESS_SECRET, "user-1");
    const substituted = makeToken(env.JWT_ACCESS_SECRET, "attacker");
    const { socket, hello } = await connectWithGatewayHeaders(port, substituted, {
      "x-gateway-token": verified,
      "x-gateway-user-id": "user-1",
    });
    expect((await hello).userId).toBe("user-1");
    socket.disconnect();
    await cleanup();
  });

  it("refuses a token whose identity disagrees with the gateway header", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1");
    await expect(connectWithGatewayHeaders(port, token, { "x-gateway-user-id": "someone-else" }))
      .rejects.toThrow(/identity mismatch/i);
    await cleanup();
  });

  it("refuses a legacy marker on a socket carrying gateway auth headers", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-1");
    await expect(connectWithGatewayHeaders(port, token, {
      "x-gateway-token": token,
      "x-gateway-user-id": "user-1",
    }, { aviator: "1" })).rejects.toThrow(/legacy marker/i);
    await cleanup();
  });
});

describe("input validation", () => {
  it("accepts a sane bet id", () => {
    expect(isValidBetId("bet_abc123")).toBe(true);
  });
  it("rejects path traversal in a bet id", () => {
    // the betId is interpolated into a URL path, so this must never pass
    for (const bad of ["../admin", "a/b", "a?x=1", "a#f", "", 42, null]) {
      expect(isValidBetId(bad as string)).toBe(false);
    }
  });
  it("rejects a hostile path-traversal bet id that would retarget the call", () => {
    expect(isValidBetId("../../internal/config")).toBe(false);
  });

  it("accepts a valid amount within the cap", () => {
    expect(isValidAmount("10.5", "1000")).toBe(true);
    expect(isValidAmount("1000", "1000")).toBe(true);
  });
  it("rejects zero, negative, over-cap and malformed amounts", () => {
    for (const bad of ["0", "-5", "1000.01", "abc", "1e3", "", "9".repeat(21), null, 10]) {
      expect(isValidAmount(bad as string, "1000")).toBe(false);
    }
  });
  it("rejects a precision beyond 8dp", () => {
    expect(isValidAmount("1.123456789", "1000")).toBe(false);
  });
});

describe("bounded feed", () => {
  it("keeps only the newest entries", () => {
    const feed = new BoundedFeed(3);
    for (let i = 0; i < 10; i++) feed.push({ username: "u", amount: String(i), game: "crash", at: i });
    const all = feed.all();
    expect(all).toHaveLength(3);
    expect(all.map((a) => a.amount)).toEqual(["7", "8", "9"]);
  });
  it("does not grow without bound under sustained load", () => {
    const feed = new BoundedFeed(50);
    for (let i = 0; i < 100_000; i++) feed.push({ username: "u", amount: "1", game: "crash", at: i });
    expect(feed.size).toBe(50);
  });
});

describe("username anonymisation", () => {
  it("does not collide for two ids that collided under the old 32-bit digest", () => {
    // These two real uuids both hashed to "player_1wi5v". Cosmetic here -- the alias is
    // only a display name in a room everyone can already see -- but the same
    // copy-pasted digest fed two real money keys, so it is fixed with them.
    expect(anonFor("ae5d165f-de1d-4b3f-afe1-7000073c8b89")).not.toBe(anonFor("c82ceabc-9c78-49c6-8f58-204e560e8bd3"));
  });

  it("never emits a raw user id", () => {
    const uid = "11111111-2222-3333-4444-555555555555";
    const name = anonFor(uid);
    expect(name).not.toContain(uid);
    expect(name).toMatch(/^player_[0-9a-z]+$/);
  });
  it("is stable for the same account so the feed is consistent", () => {
    expect(anonFor("u-1")).toBe(anonFor("u-1"));
    expect(anonFor("u-1")).not.toBe(anonFor("u-2"));
  });
});

describe("game client", () => {
  it("sends the service token and never the player's", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push([String(url), init]);
      return new Response(JSON.stringify({ data: { betId: "b1", amount: "10", balance: "90" } }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new HttpGameClient(env, fetchImpl);
    const result = await client.placeBet({
      userId: "u1", roundId: "r1", amount: "10", idempotencyKey: "key-12345678",
    });

    expect(result.ok).toBe(true);
    const headers = calls[0]![1]!.headers as Record<string, string>;
    expect(headers["x-service-token"]).toBe(env.SERVICE_TOKEN);
    expect(String(calls[0]![1]!.body)).toContain('"userId":"u1"');
    // the player's own identity is what the game service needs, and the shared
    // service token is what authenticates the call -- never the other way round
    expect(String(calls[0]![1]!.body)).not.toContain(env.JWT_ACCESS_SECRET);
  });

  it("surfaces the game's rejection reason instead of a generic failure", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: "BET_WINDOW_CLOSED", message: "bets only accepted in WAITING" } }), { status: 422 }),
    ) as unknown as typeof fetch;
    const result = await new HttpGameClient(env, fetchImpl).placeBet({
      userId: "u1", roundId: "r1", amount: "10", idempotencyKey: "key-12345678",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("bets only accepted in WAITING");
      expect(result.code).toBe("BET_WINDOW_CLOSED");
    }
  });

  it("survives a non-JSON error body from a proxy", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>502</html>", { status: 502 })) as unknown as typeof fetch;
    const result = await new HttpGameClient(env, fetchImpl).placeBet({
      userId: "u1", roundId: "r1", amount: "10", idempotencyKey: "key-12345678",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(502);
  });
});

describe("socket behaviour", () => {
  let http: { server: HttpServer };
  let handle: ReturnType<typeof buildRealtime>;
  let bus: FakeEventBus;
  let game: StubGame;
  let port: number;

  beforeEach(async () => {
    game = new StubGame();
    const made = makeHandle(game);
    http = made.http; handle = made.handle; bus = made.bus; game = made.game;
    port = await listen(http);
  });

  const cleanup = async () => { await handle.shutdown(); await new Promise((r) => http.server.close(r)); };

  it("announces a gateway drain before closing connected sockets", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const drained = once<Record<string, never>>(s, SERVER_EVENTS.serverReconnect, 1000);
    await cleanup();
    await expect(drained).resolves.toEqual({});
  });

  it("connects an authenticated client and greets it", async () => {
    const { socket: s, hello: greeting } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const hello = await greeting;
    expect(hello.userId).toBe("user-1");
    expect(Array.isArray(hello.feed)).toBe(true);
    s.disconnect(); await cleanup();
  });

  it("backfills the current feed to a newly connected client", async () => {
    // a client joining mid-round must see the bets already on screen
    const a = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    await bus.streamHandler!({ id: "f1", type: "bet.placed", publishedAt: "", payload: { betId: "b", userId: "u-a", amount: "10", game: "crash" } } as never);
    await new Promise((r) => setTimeout(r, 80));
    const b = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-2"));
    const { hello } = b;
    const feed = (await hello).feed as Array<{ amount: string }>;
    expect(feed.length).toBeGreaterThan(0);
    expect(feed[0]!.amount).toBe("10");
    a.socket.disconnect(); b.socket.disconnect(); await cleanup();
  });

  it("refuses an unauthenticated connection", async () => {
    await expect(connect(port, "not-a-jwt")).rejects.toThrow();
    await cleanup();
  });

  it("places a bet and confirms it to the user", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const accepted = once<{ betId: string; balance: string }>(s, SERVER_EVENTS.betAccepted);
    const acceptedNotification = once<{ betId: string; amount: string; at: number }>(s, SERVER_EVENTS.notificationBetAccepted);
    s.emit(CLIENT_EVENTS.betPlace, { roundId: "r1", amount: "10", idempotencyKey: "key-12345678" });
    const out = await accepted;
    expect(out.betId).toBe("bet_1");
    expect(game.calls[0]!.kind).toBe("place");
    const notification = await acceptedNotification;
    expect(notification.betId).toBe("bet_1");
    expect(notification.amount).toBe("10");
    s.disconnect(); await cleanup();
  });

  it("forwards a dual-panel marker from a canonical bet to the game service", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const accepted = once<{ betId: string }>(s, SERVER_EVENTS.betAccepted);
    s.emit(CLIENT_EVENTS.betPlace, {
      roundId: "r1", amount: "10", idempotencyKey: "key-12345678", panel: "s",
    });
    await accepted;
    expect(game.calls[0]!.input).toMatchObject({ panel: "s" });
    s.disconnect(); await cleanup();
  });

  it("forwards the protocol bet panel rather than forcing the legacy panel", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const replied = new Promise<ProtocolServerFrame>((resolve) => {
      const handler = (frame: ProtocolServerFrame): void => {
        if (frame.reqId !== key) return;
        s.off(PROTOCOL_EVENT, handler);
        resolve(frame);
      };
      s.on(PROTOCOL_EVENT, handler);
    });
    s.emit(PROTOCOL_EVENT, {
      t: "bet",
      reqId: key,
      data: { roundId: "r1", amount: "10", panel: "s", idempotencyKey: key },
    });
    expect(await replied).toMatchObject({ t: "bet_ok", reqId: key });
    expect(game.calls[0]!.input).toMatchObject({ panel: "s" });
    s.disconnect(); await cleanup();
  });

  it("rejects a bad amount without calling the game service", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string }>(s, SERVER_EVENTS.betRejected);
    s.emit(CLIENT_EVENTS.betPlace, { roundId: "r1", amount: "-999999", idempotencyKey: "key-12345678" });
    const out = await rejected;
    expect(out.reason).toMatch(/invalid bet amount/i);
    expect(game.calls).toHaveLength(0);
    s.disconnect(); await cleanup();
  });

  it("requires a client-supplied idempotency key", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string }>(s, SERVER_EVENTS.betRejected);
    s.emit(CLIENT_EVENTS.betPlace, { roundId: "r1", amount: "10" });
    expect((await rejected).reason).toMatch(/idempotency/i);
    s.disconnect(); await cleanup();
  });

  it("relays the game's rejection to the user", async () => {
    game.next = { ok: false, status: 422, reason: "bets only accepted in WAITING", code: "BET_WINDOW_CLOSED" };
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string }>(s, SERVER_EVENTS.betRejected);
    s.emit(CLIENT_EVENTS.betPlace, { roundId: "r1", amount: "10", idempotencyKey: "key-12345678" });
    expect((await rejected).reason).toBe("bets only accepted in WAITING");
    s.disconnect(); await cleanup();
  });

  it("does not take down the socket when the game service is down", async () => {
    game.throwOn = "place";
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string }>(s, SERVER_EVENTS.betRejected);
    s.emit(CLIENT_EVENTS.betPlace, { roundId: "r1", amount: "10", idempotencyKey: "key-12345678" });
    expect((await rejected).reason).toMatch(/could not place bet/i);
    expect(s.connected).toBe(true);
    s.disconnect(); await cleanup();
  });

  it("refuses a path-traversal betId on cashout", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string }>(s, SERVER_EVENTS.betRejected);
    s.emit(CLIENT_EVENTS.betCashout, { betId: "../../internal/config" });
    expect((await rejected).reason).toMatch(/invalid betId/i);
    expect(game.calls).toHaveLength(0);
    s.disconnect(); await cleanup();
  });

  it("cashes out and confirms the payout", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const done = once<{ payout: string }>(s, SERVER_EVENTS.betCashedOut);
    const doneNotification = once<{ payout: string; balance: string }>(s, SERVER_EVENTS.notificationBetCashedOut);
    s.emit(CLIENT_EVENTS.betCashout, { betId: "bet_1" });
    expect((await done).payout).toBe("25");
    const notification = await doneNotification;
    expect(notification.payout).toBe("25");
    s.disconnect(); await cleanup();
  });

  it("rejects a refused cash-out instead of acking it as paid", async () => {
    game.cashoutNext = { ok: false, status: 422, reason: "round already crashed" };
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const rejected = once<{ reason: string; code?: string }>(s, SERVER_EVENTS.betRejected);
    let paid = false;
    s.on(SERVER_EVENTS.betCashedOut, () => { paid = true; });
    s.emit(CLIENT_EVENTS.betCashout, { betId: "bet_1" }, (ack: { ok: boolean; reason?: string }) => {
      expect(ack.ok).toBe(false);
      expect(ack.reason).toMatch(/already crashed/i);
    });
    expect((await rejected).reason).toMatch(/already crashed/i);
    // no payout frame may be emitted for a refusal
    expect(paid).toBe(false);
    s.disconnect(); await cleanup();
  });

  it("withholds the seed on crash and fans the reveal only after settlement", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    // A handler alone is not enough: the stream subscription must actually
    // include the reveal event or production would never deliver this frame.
    expect(bus.subscribed).toContain("round.revealed");
    const protocolFrames: Array<{ t?: string; data?: Record<string, unknown> }> = [];
    s.on(PROTOCOL_EVENT, (frame: { t?: string; data?: Record<string, unknown> }) => { protocolFrames.push(frame); });
    const crashed = once<{ crashPoint: string; serverSeed?: string; clientSeed?: string; nonce?: number }>(s, SERVER_EVENTS.roundCrash);
    const crashedNotification = once<{ roundId: string; crashPoint: string }>(s, SERVER_EVENTS.notificationRoundCrashed);
    await bus.streamHandler!({
      id: "e1",
      type: "round.crashed",
      publishedAt: "",
      // Even a malformed upstream frame carrying seed material must not leak it
      // before settlement; only the public outcome is forwarded here.
      payload: { roundId: "r1", crashPoint: "2.05", serverSeed: "server-1", clientSeed: "client-1", nonce: 7 },
    } as never);
    expect(await crashed).toMatchObject({ roundId: "r1", crashPoint: "2.05" });
    expect(JSON.stringify(await crashed)).not.toContain("server-1");
    expect((await crashedNotification).crashPoint).toBe("2.05");
    await new Promise<void>((r) => setTimeout(r, 20));
    expect(JSON.stringify(protocolFrames)).not.toContain("server-1");
    expect(JSON.stringify(protocolFrames)).not.toContain("client-1");

    await bus.streamHandler!({
      id: "e2",
      type: "round.revealed",
      publishedAt: "",
      payload: {
        roundId: "r1",
        crashPoint: "2.05",
        serverSeedHash: "commitment-hash",
        serverSeed: "server-1",
        clientSeed: "client-1",
        nonce: 7,
      },
    } as never);
    await new Promise<void>((r) => setTimeout(r, 20));
    const reveal = protocolFrames.filter((f) => f.t === "crash").at(-1);
    expect(reveal?.data).toMatchObject({ roundId: "r1", crashPoint: "2.05", serverSeed: "server-1", clientSeed: "client-1", nonce: 7 });
    s.disconnect(); await cleanup();
  });

  it("routes round.tick from the redis channel, not the stream", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const tick = once<{ multiplier: string }>(s, SERVER_EVENTS.roundTick);
    expect(bus.channel).toBe("round.tick");
    bus.channelHandler!({ roundId: "r1", multiplier: "1.42", elapsedMs: 4200 });
    expect((await tick).multiplier).toBe("1.42");
    s.disconnect(); await cleanup();
  });

  it("routes wallet.updated only to the owning user and forwards its movement context", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    const b = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-b"))).socket;
    let leaked = false;
    b.on(SERVER_EVENTS.walletUpdate, () => { leaked = true; });
    const mine = once<{ balance: string }>(a, SERVER_EVENTS.walletUpdate);
    const mineNotification = once<{
      balance: string; direction: string; amount: string; reason?: string; bonus?: string; at: number;
    }>(a, SERVER_EVENTS.notificationWalletUpdate);
    await bus.streamHandler!({
      id: "e2",
      type: "wallet.updated",
      publishedAt: "",
      payload: {
        userId: "user-a", balance: "77", direction: "credit", amount: "12.5",
        reason: "deposit", bonus: "3",
      },
    } as never);
    expect((await mine).balance).toBe("77");
    const notification = await mineNotification;
    expect(notification).toMatchObject({
      balance: "77", direction: "credit", amount: "12.5", reason: "deposit", bonus: "3",
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(leaked).toBe(false);
    a.disconnect(); b.disconnect(); await cleanup();
  });

  it("disconnects revoked users' sockets and tells the client why", async () => {
    const { socket: s, hello } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-revoked"));
    await hello;
    const revoked = once<Record<string, never>>(s, SERVER_EVENTS.sessionRevoked);
    const disconnected = once(s, "disconnect");

    await bus.streamHandler!({
      id: "rev-1",
      type: "session.revoked",
      publishedAt: "",
      payload: { userId: "user-revoked" },
    } as never);

    expect(await revoked).toEqual({});
    await disconnected;
    expect(s.connected).toBe(false);
    expect(bus.subscribed).toContain("session.revoked");
    await cleanup();
  });

  it("emits live wins only for a settled bet that actually paid, once per betId", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const wins: unknown[] = [];
    s.on(SERVER_EVENTS.feedLiveWins, (p) => { wins.push(p); });
    await bus.streamHandler!({ id: "e3", type: "bet.settled", publishedAt: "", payload: { betId: "b-lost", userId: "u-x", amount: "10", multiplier: "3.00", payout: "0", game: "crash" } } as never);
    await new Promise((r) => setTimeout(r, 100));
    expect(wins).toHaveLength(0);

    const won = { id: "e4", type: "bet.settled", publishedAt: "", payload: { betId: "b-won", userId: "u-y", amount: "10", multiplier: "3.00", payout: "30", game: "crash" } };
    await bus.streamHandler!(won as never);
    await new Promise((r) => setTimeout(r, 100));
    expect(wins).toHaveLength(1);

    // A durable fan-out replay delivers the same settlement again.
    await bus.streamHandler!(won as never);
    await new Promise((r) => setTimeout(r, 100));
    expect(wins).toHaveLength(1);
    s.disconnect(); await cleanup();
  });

  it("keeps the public feed free of raw user ids", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const entry = once<{ username: string }>(s, SERVER_EVENTS.feedAllBets);
    await bus.streamHandler!({ id: "e5", type: "bet.placed", publishedAt: "", payload: { betId: "b", userId: "11111111-2222-3333-4444-555555555555", amount: "10", game: "crash" } } as never);
    const out = await entry;
    expect(out.username).not.toContain("11111111");
    expect(out.username).toMatch(/^player_/);
    s.disconnect(); await cleanup();
  });

  it("acknowledges a liveness ping", async () => {
    const { socket: s } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const reply = await new Promise<{ ok: boolean }>((resolve) => {
      s.emit(CLIENT_EVENTS.pingCheck, {}, resolve);
    });
    expect(reply.ok).toBe(true);
    s.disconnect(); await cleanup();
  });
});

/**
 * The poker table's rooms.
 *
 * Two frames leave the service for every table change: `poker.table`, the
 * spectator shape, to `poker:{tableId}`, and `poker.hand`, the per-seat shape
 * that carries hole cards, to `user:{id}`. The privacy of the second depends
 * entirely on the first never being sent to the wrong room and the second
 * never being addressed to anyone but its owner, so these tests pin the
 * routing rather than the payload -- the payload is the service's own.
 */
describe("poker table rooms", () => {
  let http: { server: HttpServer };
  let handle: ReturnType<typeof buildRealtime>;
  let bus: FakeEventBus;
  let port: number;

  beforeEach(async () => {
    const made = makeHandle();
    http = made.http; handle = made.handle; bus = made.bus;
    port = await listen(http);
  });

  const cleanup = async () => { await handle.shutdown(); await new Promise((r) => http.server.close(r)); };

  const joinTable = (socket: ClientSocket, tableId: string): Promise<{ ok: boolean; reason?: string; code?: string }> =>
    new Promise((resolve) => socket.emit(CLIENT_EVENTS.pokerJoin, { tableId }, resolve));

  const spectatorView = { status: "playing", round: 0, seats: [{ userId: "user-a", holeCards: null }] };

  it("delivers table frames only to sockets that asked for that table", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    const b = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-b"))).socket;
    const c = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-c"))).socket;
    // c never joins: a player on the crash screen must not be sent table frames
    let leaked = false;
    c.on(SERVER_EVENTS.pokerTable, () => { leaked = true; });

    expect((await joinTable(a, "table-1")).ok).toBe(true);
    expect((await joinTable(b, "table-1")).ok).toBe(true);

    const mine = once<{ status: string }>(a, SERVER_EVENTS.pokerTable);
    const theirs = once<{ status: string }>(b, SERVER_EVENTS.pokerTable);
    await bus.streamHandler!({ id: "p1", type: "poker.table", publishedAt: "", payload: { tableId: "table-1", view: spectatorView } } as never);
    expect((await mine).status).toBe("playing");
    expect((await theirs).status).toBe("playing");

    await new Promise((r) => setTimeout(r, 120));
    expect(leaked).toBe(false);
    a.disconnect(); b.disconnect(); c.disconnect(); await cleanup();
  });

  it("addresses hand frames to the owning user only, never to the room", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    const b = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-b"))).socket;
    expect((await joinTable(a, "table-1")).ok).toBe(true);
    expect((await joinTable(b, "table-1")).ok).toBe(true);

    // b is in the same table room, so a room-addressed hand frame would reach
    // it with a's hole cards; only the user room may carry this event
    let leaked = false;
    b.on(SERVER_EVENTS.pokerHand, () => { leaked = true; });

    const mine = once<{ tableId: string; view: { seats: Array<{ userId: string }> } }>(a, SERVER_EVENTS.pokerHand);
    await bus.streamHandler!({ id: "p2", type: "poker.hand", publishedAt: "", payload: { tableId: "table-1", userId: "user-a", view: spectatorView } } as never);
    const out = await mine;
    expect(out.tableId).toBe("table-1");

    await new Promise((r) => setTimeout(r, 120));
    expect(leaked).toBe(false);
    a.disconnect(); b.disconnect(); await cleanup();
  });

  it("follows only the most recently joined table", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    expect((await joinTable(a, "table-1")).ok).toBe(true);
    expect((await joinTable(a, "table-2")).ok).toBe(true);

    let oldTable = false;
    a.on(SERVER_EVENTS.pokerTable, () => { oldTable = true; });
    // the screen moved on: frames for the table it left must stop arriving,
    // otherwise a socket accumulates a room per id it is ever sent
    await bus.streamHandler!({ id: "p3", type: "poker.table", publishedAt: "", payload: { tableId: "table-1", view: spectatorView } } as never);
    await new Promise((r) => setTimeout(r, 120));
    expect(oldTable).toBe(false);

    const mine = once<{ status: string }>(a, SERVER_EVENTS.pokerTable);
    await bus.streamHandler!({ id: "p4", type: "poker.table", publishedAt: "", payload: { tableId: "table-2", view: spectatorView } } as never);
    expect((await mine).status).toBe("playing");
    a.disconnect(); await cleanup();
  });

  it("refuses a table id that is not a sane room name", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    const reply = await joinTable(a, "");
    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("VALIDATION_ERROR");
    const tooLong = await joinTable(a, "x".repeat(65));
    expect(tooLong.ok).toBe(false);
    expect(tooLong.code).toBe("VALIDATION_ERROR");
    a.disconnect(); await cleanup();
  });

  it("charges joins to the connection budget like every other intent", async () => {
    // a join is cheap but it is the one intent that accumulates state: an
    // uncharged handler would be the hole the budget exists to close
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-a"))).socket;
    const ceiling = env.SOCKET_MAX_EVENTS_PER_WINDOW;
    for (let i = 0; i < ceiling; i++) {
      const r = await joinTable(a, `table-${i}`);
      expect(r.ok, `join ${i} of ${ceiling} should be allowed`).toBe(true);
    }
    const refused = await joinTable(a, "table-over");
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("RATE_LIMITED");
    a.disconnect(); await cleanup();
  });

  it("subscribes to both poker event types", () => {
    expect(bus.subscribed).toContain("poker.table");
    expect(bus.subscribed).toContain("poker.hand");
  });
});

describe("protocol connection budget", () => {
  let http: { server: HttpServer };
  let handle: ReturnType<typeof buildRealtime>;
  let port: number;

  beforeEach(async () => {
    const tightEnv = realtimeEnvSchema.parse({ ...env, SOCKET_MAX_EVENTS_PER_WINDOW: 1 });
    const made = makeHandle(new StubGame(), new FakeEventBus(), tightEnv);
    http = made.http; handle = made.handle;
    port = await listen(http);
  });

  const cleanup = async (): Promise<void> => {
    await handle.shutdown();
    await new Promise((r) => http.server.close(r));
  };

  it("refuses an over-budget protocol frame on the originating socket only", async () => {
    const a = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-shared"))).socket;
    const b = (await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-shared"))).socket;
    let siblingNotified = false;
    b.once(SERVER_EVENTS.betRejected, () => { siblingNotified = true; });

    const first = await new Promise<{ t: string }>((resolve) => {
      a.emit(PROTOCOL_EVENT, { t: "ping", reqId: "budget-1" }, resolve);
    });
    expect(first.t).toBe("pong");
    const refused = await new Promise<{ t: string; code?: string }>((resolve) => {
      a.emit(PROTOCOL_EVENT, { t: "ping", reqId: "budget-2" }, resolve);
    });
    expect(refused).toMatchObject({ t: "error", code: "RATE_LIMITED" });
    await new Promise((r) => setTimeout(r, 50));
    expect(siblingNotified).toBe(false);
    a.disconnect(); b.disconnect();
    await cleanup();
  });
});

describe("reconnect snapshot", () => {
  const snapshot = (): RoundSnapshotPayload => ({
    roundId: "r1",
    status: "running",
    serverSeedHash: "a".repeat(64),
    startedAt: new Date().toISOString(),
    multiplier: "1.42",
    myBets: [{ betId: "b1", amount: "10", autoCashout: null, status: "placed", clientSeed: "client-1", nonce: 1 }],
    recentHistory: [{ roundId: "r0", status: "settled", crashPoint: "2.10", serverSeedHash: "b".repeat(64) }],
    limits: {
      minBet: "1", maxBet: "1000", maxPayout: "1000", autoCashoutMin: "1.01", autoCashoutMax: "1000",
    },
  });

  let http: { server: HttpServer };
  let handle: ReturnType<typeof buildRealtime>;
  let game: StubGame;
  let port: number;
  let walletFetch: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    game = new StubGame();
    game.snapshot = snapshot();
    walletFetch = vi.fn(async () => new Response(
      JSON.stringify({ data: { balance: "77.5" } }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const made = makeHandle(game, new FakeEventBus(), env, walletFetch as unknown as typeof fetch);
    http = made.http;
    handle = made.handle;
    game = made.game;
    port = await listen(http);
  });

  const cleanup = async () => {
    await handle.shutdown();
    await new Promise((r) => http.server.close(r));
  };

  it("sends the authoritative round and wallet balance on connect and reconnect", async () => {
    const first = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    expect(await first.snapshot).toMatchObject({
      roundId: "r1",
      status: "running",
      multiplier: "1.42",
      balance: "77.5",
      myBets: [{ betId: "b1", status: "placed" }],
      recentHistory: [{ roundId: "r0", crashPoint: "2.10" }],
    });
    // A reconnect snapshot is a read model, not a settlement input.
    expect(Object.keys(await first.snapshot)).not.toContain("serverSeed");
    expect(String(walletFetch.mock.calls[0]![0])).toContain("/internal/wallet/balances/user-1");
    expect(game.snapshotCalls).toEqual(["user-1"]);
    first.socket.disconnect();

    const second = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    expect((await second.snapshot).balance).toBe("77.5");
    expect(game.snapshotCalls).toEqual(["user-1", "user-1"]);
    expect(walletFetch).toHaveBeenCalledTimes(2);
    second.socket.disconnect();
    await cleanup();
  });

  it("keeps the socket alive and emits an idle protocol snapshot when no round or balance can be loaded", async () => {
    game.snapshot = null;
    walletFetch.mockRejectedValueOnce(new Error("wallet unavailable"));
    const { socket, protocol } = await connect(port, makeToken(env.JWT_ACCESS_SECRET, "user-1"));
    const frame = await protocol;
    expect(frame.t).toBe("snapshot");
    const data = frame.data as { round?: { roundId: string | null; status: string }; balance?: string };
    expect(data.round).toMatchObject({ roundId: null, status: "idle" });
    expect(data.balance).toBe("0");
    expect(socket.connected).toBe(true);
    socket.disconnect();
    await cleanup();
  });
});

describe("legacy Aviator handshake limits", () => {
  it("caps pending legacy sockets and frees the slot on disconnect", async () => {
    const made = makeHandle(new StubGame(), new FakeEventBus(), legacyEnv({ MAX_PENDING_LEGACY_SOCKETS: 1 }));
    const port = await listen(made.http);
    try {
      const first = await connectLegacy(port);
      expect(made.handle.pendingLegacyCount()).toBe(1);

      // a second unauthenticated socket is refused rather than queued forever
      await expect(connectLegacy(port)).rejects.toThrow(/limit/i);
      expect(made.handle.pendingLegacyCount()).toBe(1);

      first.disconnect();
      await new Promise((r) => setTimeout(r, 30));
      expect(made.handle.pendingLegacyCount()).toBe(0);

      const next = await connectLegacy(port);
      expect(next.connected).toBe(true);
      next.disconnect();
    } finally {
      await made.handle.shutdown();
      await new Promise((r) => made.http.server.close(r));
    }
  });

  it("disconnects a pending legacy socket that never sends enterRoom", async () => {
    const made = makeHandle(
      new StubGame(),
      new FakeEventBus(),
      legacyEnv({ MAX_PENDING_LEGACY_SOCKETS: 1, LEGACY_HANDSHAKE_TIMEOUT_MS: 80 }),
    );
    const port = await listen(made.http);
    try {
      const socket = await connectLegacy(port);
      const reason = await once<string>(socket, "disconnect");
      expect(reason).toBe("io server disconnect");
      expect(made.handle.pendingLegacyCount()).toBe(0);

      // the timed-out socket no longer occupies the only pending slot
      const next = await connectLegacy(port);
      expect(next.connected).toBe(true);
      next.disconnect();
    } finally {
      await made.handle.shutdown();
      await new Promise((r) => made.http.server.close(r));
    }
  });

  it("clears the handshake timeout and pending slot after a valid enterRoom", async () => {
    const made = makeHandle(
      new StubGame(),
      new FakeEventBus(),
      legacyEnv({ MAX_PENDING_LEGACY_SOCKETS: 1, LEGACY_HANDSHAKE_TIMEOUT_MS: 80 }),
    );
    const port = await listen(made.http);
    try {
      const socket = await connectLegacy(port);
      socket.emit("enterRoom", { token: makeToken(env.JWT_ACCESS_SECRET, "legacy-user", 3600) });
      await once(socket, "getBetLimits");
      // long past the handshake deadline: an authenticated socket must survive it
      await new Promise((r) => setTimeout(r, 150));
      expect(socket.connected).toBe(true);
      expect(made.handle.pendingLegacyCount()).toBe(0);

      const next = await connectLegacy(port);
      expect(next.connected).toBe(true);
      socket.disconnect();
      next.disconnect();
    } finally {
      await made.handle.shutdown();
      await new Promise((r) => made.http.server.close(r));
    }
  });
});
