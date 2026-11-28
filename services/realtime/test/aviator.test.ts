import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import Fastify from "fastify";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";
import { LEGACY_VIEW_TOKEN_TYPE } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import {
  AVIATOR_SERVER_EVENTS,
  createAviatorAdapter,
  type LegacyStateFanout,
} from "../src/aviator.js";
import {
  buildRealtime,
  makeToken,
  GAME_ROOM,
  LEGACY_VIEW_TOKEN_TTL_SECONDS,
  type RealtimeOptions,
} from "../src/realtime.js";
import { buildRealtimeService } from "../src/app.js";
import type { GameClient, BetPlaceResult, HttpGameClient } from "../src/game-client.js";

const env: RealtimeEnv = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  AUTH_URL: "http://localhost:3001",
  WALLET_URL: "http://localhost:3002",
  AVIATOR_MIN_BET: "1",
  AVIATOR_MAX_BET: "1000",
  AVIATOR_HISTORY_MAX: 5,
  HEARTBEAT_MS: 60_000,
  STALE_SOCKET_MS: 120_000,
  LOG_LEVEL: "silent",
});

const silentLogger = {
  info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined,
};

class FakeEventBus {
  streamHandler: ((e: EventEnvelope) => Promise<void> | void) | null = null;
  channelHandlers = new Map<string, (m: Record<string, unknown>) => void>();
  /** The round.tick handler used by the existing lifecycle test. */
  get channelHandler(): ((m: Record<string, unknown>) => void) | null {
    return this.channelHandlers.get("round.tick") ?? null;
  }
  async subscribe(handler: (e: EventEnvelope) => Promise<void> | void) {
    this.streamHandler = handler;
    return async () => undefined;
  }
  async subscribeChannel(channel: string, handler: (m: Record<string, unknown>) => void) {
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

class AviatorGame implements GameClient {
  calls: Array<{ kind: string; input: unknown }> = [];
  placeResults: BetPlaceResult[] = [];
  cashoutResult: BetPlaceResult = { ok: true, betId: "bet_f", amount: "25.00000000", balance: "115.00000000", multiplier: "2.50" };

  async getCurrentRound() {
    return { roundId: "round-1", status: "waiting" as const, startsAt: new Date(0).toISOString() };
  }
  async placeBet(input: { userId: string; roundId: string; amount: string; autoCashout?: string; idempotencyKey: string }): Promise<BetPlaceResult> {
    this.calls.push({ kind: "place", input });
    return this.placeResults.shift() ?? {
      ok: true,
      betId: `bet_${this.calls.length}`,
      amount: input.amount,
      balance: "90.00000000",
    };
  }
  async cashoutBet(input: { betId: string; userId: string }): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cashout", input });
    return this.cashoutResult;
  }
  async cancelBet(input: { betId: string; userId: string }): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cancel", input });
    return { ok: true, betId: input.betId, amount: "0", balance: "100" };
  }
}

const noFetch: typeof fetch = vi.fn(async () => new Response("{}", { status: 200 }));

type RgCheck = NonNullable<RealtimeOptions["checkResponsibleGaming"]>;
const allowAll: RgCheck = async () => ({ allowed: true });

function makeHandle(game = new AviatorGame(), bus = new FakeEventBus(), checkRg: RgCheck = allowAll) {
  const http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  const handle = buildRealtime({
    env,
    game,
    eventBus: bus.asBus(),
    logger: silentLogger,
    httpServer: http.server,
    fetchImpl: noFetch,
    checkResponsibleGaming: checkRg,
    sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice("session:".length) : null) },
  });
  return { handle, bus, game, http };
}

async function listen(http: { server: HttpServer }): Promise<number> {
  await new Promise<void>((r) => http.server.listen(0, r));
  const addr = http.server.address();
  return typeof addr === "object" && addr ? addr.port : 0;
}

function connectLegacy(port: number): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      query: { aviator: "1" },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => reject(new Error("legacy connect timeout")), 4000);
    socket.on("connect", () => { clearTimeout(timer); resolve(socket); });
    socket.on("connect_error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function once<T = unknown>(socket: ClientSocket, event: string, ms = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    socket.once(event, (payload: T) => { clearTimeout(timer); resolve(payload); });
  });
}

async function emitEvent(bus: FakeEventBus, type: string, payload: Record<string, unknown>) {
  await bus.streamHandler!({ id: `${type}-${Math.random()}`, type, publishedAt: new Date().toISOString(), payload } as EventEnvelope);
}

describe("Aviator legacy socket transport", () => {
  let sockets: ClientSocket[] = [];
  let closers: Array<() => Promise<void>> = [];

  beforeEach(() => { sockets = []; closers = []; });
  afterEach(async () => {
    sockets.forEach((s) => s.disconnect());
    await Promise.all(closers.map((close) => close()));
  });

  async function setup(game = new AviatorGame(), bus = new FakeEventBus(), checkRg: RgCheck = allowAll) {
    const made = makeHandle(game, bus, checkRg);
    const port = await listen(made.http);
    closers.push(async () => {
      made.handle.io.close();
      await new Promise<void>((r) => made.http.server.close(() => r()));
    });
    const socket = await connectLegacy(port);
    sockets.push(socket);
    return { ...made, socket };
  }

  it("allows a tokenless Aviator socket but refuses bets until enterRoom verifies a cert", async () => {
    const { game, socket } = await setup();

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    expect(await error).toMatchObject({ index: "f", message: "not authenticated" });
    expect(game.calls).toHaveLength(0);
  });

  it("rejects an invalid cert without emitting any account snapshot", async () => {
    const { socket } = await setup();

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    const snapshot = vi.fn();
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, snapshot);
    socket.emit("enterRoom", { token: "not-a-jwt" });

    expect((await error).index).toBe("f");
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("refuses enterRoom after an explicit session revocation", async () => {
    const sid = "user-revoked-legacy";
    // makeToken binds sid to the userId; that is the session auth deletes.
    const token = makeToken(env.JWT_ACCESS_SECRET, sid);
    const bus = new FakeEventBus();
    const { game, socket } = await setup(new AviatorGame(), bus);
    await emitEvent(bus, "session.revoked", { userId: sid, sid });

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    const snapshot = vi.fn();
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, snapshot);
    socket.emit("enterRoom", { token });

    expect(await error).toMatchObject({ index: "f", message: "session revoked" });
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshot).not.toHaveBeenCalled();
    expect(game.calls).toHaveLength(0);
  });

  it("acks a valid enterRoom with a short-lived, userId-bound view token", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-view-token", 3600);
    const { socket, handle } = await setup();

    const ack = await new Promise<{ ok: boolean; viewToken?: string }>((resolve) => {
      socket.emit("enterRoom", { token }, resolve);
    });
    expect(ack.ok).toBe(true);
    expect(typeof ack.viewToken).toBe("string");

    const decoded = jwt.verify(ack.viewToken!, env.JWT_ACCESS_SECRET, {
      algorithms: ["HS256"],
      issuer: "gp-auth",
    }) as jwt.JwtPayload;
    expect(decoded.sub).toBe("user-view-token");
    expect(decoded.sid).toBe("user-view-token");
    expect(decoded.type).toBe(LEGACY_VIEW_TOKEN_TYPE);
    expect(decoded.exp! - decoded.iat!).toBe(LEGACY_VIEW_TOKEN_TTL_SECONDS);
    // the same token is kept on the socket's per-connection state
    const sockets = [...handle.io.sockets.sockets.values()];
    expect(sockets.some((s) => s.data.legacyViewToken === ack.viewToken)).toBe(true);
  });

  it("does not mint a view token for an invalid cert", async () => {
    const { socket } = await setup();
    const ack = await new Promise<{ ok: boolean; viewToken?: string }>((resolve) => {
      socket.emit("enterRoom", { token: "not-a-jwt" }, resolve);
    });
    expect(ack.ok).toBe(false);
    expect(ack.viewToken).toBeUndefined();
  });

  it("refuses a self-excluded account at enterRoom, before it can read the feed", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-excluded", 3600);
    const denyRg: RgCheck = async () => ({ allowed: false, code: "SELF_EXCLUDED", message: "account excluded" });
    const { socket } = await setup(new AviatorGame(), new FakeEventBus(), denyRg);

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    const snapshot = vi.fn();
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, snapshot);
    socket.emit("enterRoom", { token });

    expect(await error).toMatchObject({ index: "f", message: "account excluded" });
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("sends the exact legacy snapshot shapes after a valid cert", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-aviator", 3600);
    const { socket } = await setup();

    const limits = once<{ min: number; max: number }>(socket, AVIATOR_SERVER_EVENTS.getBetLimits);
    const infos: Array<Record<string, unknown>> = [];
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, (v) => infos.push(v));
    const states = once<Record<string, unknown>[]>(socket, AVIATOR_SERVER_EVENTS.myBetState);
    const gameState = once<Record<string, unknown>>(socket, AVIATOR_SERVER_EVENTS.gameState);

    socket.emit("enterRoom", { token });

    expect(await limits).toEqual({ min: 1, max: 1000 });
    expect(await states).toMatchObject({ f: { betted: false }, s: { betted: false } });
    const gs = await gameState;
    expect(Object.keys(gs).sort()).toEqual(["GameState", "currentNum", "currentSecondNum", "time"]);
    expect(["BET", "PLAYING", "GAMEEND"]).toContain(gs.GameState);
    expect(infos[0]).toMatchObject({ balance: 0, userType: false, img: "", userName: expect.any(String) });
  });

  it("places independent f and s stakes and maps target to server-enforced autoCashout", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-dual", 3600);
    const { game, socket } = await setup();

    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    const states: Array<Record<string, unknown>> = [];
    socket.on(AVIATOR_SERVER_EVENTS.myBetState, (v) => states.push(v));
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2.5, auto: false });
    await once(socket, AVIATOR_SERVER_EVENTS.success);
    socket.emit("playBet", { type: "s", betAmount: 5, target: 3, auto: false });
    await once(socket, AVIATOR_SERVER_EVENTS.success);

    const places = game.calls.filter((c) => c.kind === "place").map((c) => c.input as {
      amount: string; autoCashout: string; idempotencyKey: string; roundId: string;
    });
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({ amount: "10.00000000", autoCashout: "2.50000000", roundId: "round-1" });
    expect(places[1]).toMatchObject({ amount: "5.00000000", autoCashout: "3.00000000" });
    expect(places[0]!.idempotencyKey).not.toBe(places[1]!.idempotencyKey);
    const latest = states[states.length - 1] as { f: { betted: boolean }; s: { betted: boolean } };
    expect(latest.f.betted).toBe(true);
    expect(latest.s.betted).toBe(true);
  });

  it("refuses a second stake in the same slot", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-dupe-slot", 3600);
    const { game, socket } = await setup();
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    await once(socket, AVIATOR_SERVER_EVENTS.success);
    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });

    expect(await error).toMatchObject({ index: "f" });
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
  });

  it("claims a slot synchronously so two concurrent frames cannot debit twice", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-race", 3600);
    // A slow Game call forces the second frame to arrive while the first is
    // awaiting: this is the exact window the old openBets-only guard missed.
    class SlowGame extends AviatorGame {
      override async placeBet(input: { userId: string; roundId: string; amount: string; autoCashout?: string; idempotencyKey: string }) {
        await new Promise((r) => setTimeout(r, 20));
        return super.placeBet(input);
      }
    }
    const game = new SlowGame();
    const { socket } = await setup(game);
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    const errors: Array<{ index: string; message: string }> = [];
    socket.on(AVIATOR_SERVER_EVENTS.error, (v) => errors.push(v));
    const accepted = once(socket, AVIATOR_SERVER_EVENTS.success);
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    await accepted;
    await new Promise((r) => setTimeout(r, 30));

    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ index: "f", message: "bet already placed" });
  });

  it("emits finishGame once for a manual cashout and refuses a duplicate", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-cash", 3600);
    const { game, socket } = await setup();
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    await once(socket, AVIATOR_SERVER_EVENTS.success);

    const finished = once<Record<string, unknown>>(socket, AVIATOR_SERVER_EVENTS.finishGame);
    socket.emit("cashOut", { type: "f", endTarget: 9.99 });
    const payload = await finished;
    expect(payload).toMatchObject({
      f: { betted: false, cashouted: true, betAmount: 10, target: 2, cashAmount: 25 },
    });

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    socket.emit("cashOut", { type: "f", endTarget: 9.99 });
    expect((await error).message).toBe("no active bet");
    expect(game.calls.filter((c) => c.kind === "cashout")).toHaveLength(1);
  });

  it("settles an auto-cashout from the event stream exactly once", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-auto", 3600);
    const { socket, bus, handle } = await setup();
    const names: string[] = [];
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, (v: { userName: string }) => names.push(v.userName));
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));
    socket.emit("playBet", { type: "s", betAmount: 5, target: 1.5, auto: false });
    await once(socket, AVIATOR_SERVER_EVENTS.success);
    const finishes: Array<Record<string, unknown>> = [];
    socket.on(AVIATOR_SERVER_EVENTS.finishGame, (v) => finishes.push(v));
    const settled = {
      betId: "bet_1",
      userId: "user-auto",
      amount: "5",
      multiplier: "1.50",
      payout: "7.50",
      status: "won",
    };
    await emitEvent(bus, "bet.settled", settled);
    await emitEvent(bus, "bet.settled", settled);
    await new Promise((r) => setTimeout(r, 30));

    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({ s: { cashouted: true, cashAmount: 7.5, target: 1.5 } });
    expect(handle.aviator.myInfoByName("someone-else")).toMatchObject({ status: false });

    // The gateway path filters by the verified userId, not by a display name.
    expect(handle.aviator.myInfo("user-auto").data).toHaveLength(1);
    expect(handle.aviator.myInfo("someone-else").data).toEqual([]);
    expect(handle.aviator.myInfo("").status).toBe(false);

    // `my-info` is keyed by the display name the legacy client was given.
    const history = handle.aviator.myInfoByName(names[0]);
    expect(history.status).toBe(true);
    expect(history.data).toHaveLength(1);
    expect(history.data[0]).toMatchObject({ betAmount: 5, cashoutAt: 1.5, target: 1.5, cashouted: true });
    expect(history.data[0]).not.toHaveProperty("userId");
    expect(handle.aviator.topHistory("day").data).toHaveLength(1);
    expect(handle.aviator.topHistory("week").data).toEqual([]);
  });

  it("emits finishGame for a settlement whose local bet is missing", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-missing-bet", 3600);
    const { socket, bus, handle } = await setup();
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    const finishes: Array<Record<string, unknown>> = [];
    socket.on(AVIATOR_SERVER_EVENTS.finishGame, (v) => finishes.push(v));
    // The stream event may be consumed by a node that never handled playBet.
    await emitEvent(bus, "bet.settled", {
      betId: "bet-miss", userId: "user-missing-bet", amount: "10", multiplier: "2.5", payout: "25", status: "won",
    });
    await new Promise((r) => setTimeout(r, 30));

    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({ f: { betted: false, cashouted: true, cashAmount: 25 } });
    expect(handle.aviator.myInfo("user-missing-bet").data).toHaveLength(1);
  });

  it("replicates settlement state to a second instance without duplicating the frame", () => {
    type Handler = Parameters<LegacyStateFanout["subscribe"]>[0];
    const handlers: Handler[] = [];
    const received: Array<{ instance: number; kind: string }> = [];
    let nextInstance = 0;
    const fanout: LegacyStateFanout = {
      publish: (event) => handlers.slice().forEach((h) => h(event)),
      subscribe: (handler) => {
        const instance = nextInstance++;
        const wrapped: Handler = (event) => {
          received.push({ instance, kind: event.kind });
          handler(event);
        };
        handlers.push(wrapped);
        return () => {
          const at = handlers.indexOf(wrapped);
          if (at >= 0) handlers.splice(at, 1);
        };
      },
    };
    const makeAdapter = () => {
      const frames: Array<{ room: string; event: string; payload: unknown }> = [];
      const adapter = createAviatorAdapter({
        env,
        game: new AviatorGame(),
        room: GAME_ROOM,
        io: {
          to: (target: string) => ({
            emit: (event: string, payload?: unknown) => { frames.push({ room: target, event, payload }); },
          }),
        },
        stateFanout: fanout,
      });
      return { adapter, frames };
    };
    const a = makeAdapter();
    const b = makeAdapter();
    try {
      a.adapter.onBetPlaced({ userId: "user-two", betId: "bet-two", amount: "10", multiplier: "2" });
      // The peer receives the state event, but does not re-emit the frame: the
      // consuming instance's io.emit already reaches every socket via the
      // Socket.IO Redis adapter.
      expect(received).toContainEqual({ instance: 1, kind: "bet.placed" });
      expect(b.frames).toHaveLength(0);

      // Only instance A read the settlement stream. B had no local open bet.
      a.adapter.onBetSettled({
        betId: "bet-two", userId: "user-two", amount: "10", multiplier: "2", payout: "20", status: "won",
      });
      expect(received).toContainEqual({ instance: 1, kind: "bet.settled" });
      expect(a.frames.filter((f) => f.event === AVIATOR_SERVER_EVENTS.finishGame)).toHaveLength(1);
      expect(b.frames.filter((f) => f.event === AVIATOR_SERVER_EVENTS.finishGame)).toHaveLength(0);
      // B still converged its local view, so its REST/my-info reads agree.
      expect(b.adapter.myInfo("user-two").data).toHaveLength(1);
    } finally {
      a.adapter.close();
      b.adapter.close();
    }
  });

  it("translates round lifecycle frames and publishes the last hand as previousHand", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-rounds", 3600);
    const { socket, bus } = await setup();
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    const transitions: string[] = [];
    socket.on(AVIATOR_SERVER_EVENTS.gameState, (v: { GameState: string }) => transitions.push(v.GameState));
    const historyEvents: number[][] = [];
    socket.on(AVIATOR_SERVER_EVENTS.history, (v) => historyEvents.push(v));

    await emitEvent(bus, "round.waiting", { roundId: "round-2", startsAt: new Date(1000).toISOString() });
    await emitEvent(bus, "round.started", { roundId: "round-2", startedAt: new Date(2000).toISOString() });
    bus.channelHandler!({ roundId: "round-2", multiplier: "1.42", elapsedMs: 4200 });
    await emitEvent(bus, "round.crashed", { roundId: "round-2", crashPoint: "2.05" });
    await emitEvent(bus, "round.waiting", { roundId: "round-3", startsAt: new Date(3000).toISOString() });
    await new Promise((r) => setTimeout(r, 30));

    expect(transitions).toEqual(["BET", "PLAYING", "PLAYING", "GAMEEND", "BET"]);
    expect(historyEvents.at(-1)).toEqual([2.05]);
  });
});

describe("Aviator REST compatibility (service-to-service)", () => {
  it("requires the service token and validates the history period", async () => {
    const svc = await buildRealtimeService({
      env,
      eventBus: new FakeEventBus().asBus(),
      useRedisAdapter: false,
      checkResponsibleGaming: async () => ({ allowed: true }),
      sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice("session:".length) : null) },
    });
    try {
      const unauth = await svc.app.inject({ method: "POST", url: "/internal/aviator/my-info", payload: { name: "x" } });
      expect(unauth.statusCode).toBe(401);

      const headers = { "x-service-token": env.SERVICE_TOKEN };
      const unknown = await svc.app.inject({ method: "POST", url: "/internal/aviator/my-info", headers, payload: { name: "nobody" } });
      expect(unknown.statusCode).toBe(200);
      expect(unknown.json()).toEqual({ status: false, data: [] });

      const history = await svc.app.inject({ method: "GET", url: "/internal/aviator/history/day", headers });
      expect(history.statusCode).toBe(200);
      expect(history.json()).toEqual({ data: [] });

      const bad = await svc.app.inject({ method: "GET", url: "/internal/aviator/history/week", headers });
      expect(bad.statusCode).toBe(400);
    } finally {
      await svc.close();
    }
  });

  it("scopes the internal my-info endpoint to the userId the gateway verified", async () => {
    const bus = new FakeEventBus();
    const game = new AviatorGame();
    const svc = await buildRealtimeService({
      env: { ...env, HEARTBEAT_MS: 60_000, STALE_SOCKET_MS: 120_000 },
      eventBus: bus.asBus(),
      game: game as unknown as HttpGameClient,
      useRedisAdapter: false,
      checkResponsibleGaming: async () => ({ allowed: true }),
      sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice("session:".length) : null) },
    });
    const sockets: ClientSocket[] = [];
    try {
      await new Promise<void>((r) => svc.app.server.listen(0, r));
      const addr = svc.app.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      // the socket subscriptions are registered asynchronously at startup
      await new Promise((r) => setTimeout(r, 10));

      const socket = await connectLegacy(port);
      sockets.push(socket);
      let displayName = "";
      socket.on(AVIATOR_SERVER_EVENTS.myInfo, (v: { userName: string }) => { displayName = v.userName; });
      socket.emit("enterRoom", { token: makeToken(env.JWT_ACCESS_SECRET, "user-scoped", 3600) });
      await once(socket, AVIATOR_SERVER_EVENTS.getBetLimits);
      socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
      await once(socket, AVIATOR_SERVER_EVENTS.success);
      await emitEvent(bus, "bet.settled", {
        betId: "bet_1", userId: "user-scoped", amount: "10", multiplier: "2", payout: "20", status: "won",
      });
      await new Promise((r) => setTimeout(r, 30));

      const headers = { "x-service-token": env.SERVICE_TOKEN };
      const mine = await svc.app.inject({
        method: "POST", url: "/internal/aviator/my-info", headers, payload: { userId: "user-scoped" },
      });
      expect(mine.statusCode).toBe(200);
      expect(mine.json().data).toHaveLength(1);
      expect(mine.json().data[0]).not.toHaveProperty("userId");

      const other = await svc.app.inject({
        method: "POST", url: "/internal/aviator/my-info", headers, payload: { userId: "user-other" },
      });
      expect(other.json().data).toEqual([]);

      // the old name lookup still works for clients that have not upgraded
      const fallback = await svc.app.inject({
        method: "POST", url: "/internal/aviator/my-info", headers, payload: { name: displayName },
      });
      expect(fallback.json().data).toHaveLength(1);
    } finally {
      sockets.forEach((s) => s.disconnect());
      await svc.close();
    }
  });
});
