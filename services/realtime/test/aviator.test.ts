import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify from "fastify";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";

import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { AVIATOR_SERVER_EVENTS } from "../src/aviator.js";
import { buildRealtime, makeToken, type RealtimeOptions } from "../src/realtime.js";
import { buildRealtimeService } from "../src/app.js";
import type { GameClient, BetPlaceResult } from "../src/game-client.js";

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
  channelHandler: ((m: Record<string, unknown>) => void) | null = null;
  async subscribe(handler: (e: EventEnvelope) => Promise<void> | void) {
    this.streamHandler = handler;
    return async () => undefined;
  }
  async subscribeChannel(_channel: string, handler: (m: Record<string, unknown>) => void) {
    this.channelHandler = handler;
    return async () => undefined;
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

function makeHandle(
  game = new AviatorGame(),
  bus = new FakeEventBus(),
  checkRg: RgCheck = allowAll,
  sessionAlive?: NonNullable<RealtimeOptions["sessionAlive"]>,
) {
  const http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  const handle = buildRealtime({
    env,
    game,
    eventBus: bus.asBus(),
    logger: silentLogger,
    httpServer: http.server,
    fetchImpl: noFetch,
    checkResponsibleGaming: checkRg,
    sessionAlive,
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

  async function setup(
    game = new AviatorGame(),
    bus = new FakeEventBus(),
    checkRg: RgCheck = allowAll,
    sessionAlive?: NonNullable<RealtimeOptions["sessionAlive"]>,
  ) {
    const made = makeHandle(game, bus, checkRg, sessionAlive);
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
    const sid = "revoked-legacy-session";
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-revoked-legacy", 3600, sid);
    const bus = new FakeEventBus();
    const { game, socket } = await setup(new AviatorGame(), bus);
    await emitEvent(bus, "session.revoked", { userId: "user-revoked-legacy", sid });

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    const snapshot = vi.fn();
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, snapshot);
    socket.emit("enterRoom", { token });

    expect(await error).toMatchObject({ index: "f", message: "session revoked" });
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshot).not.toHaveBeenCalled();
    expect(game.calls).toHaveLength(0);
  });

  it("refuses enterRoom when the auth service no longer has the session", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-dead-session", 3600, "dead-session");
    const { game, socket } = await setup(new AviatorGame(), new FakeEventBus(), allowAll, async () => false);

    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    const snapshot = vi.fn();
    socket.on(AVIATOR_SERVER_EVENTS.myInfo, snapshot);
    socket.emit("enterRoom", { token });

    expect(await error).toMatchObject({ index: "f", message: "session revoked" });
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshot).not.toHaveBeenCalled();
    expect(game.calls).toHaveLength(0);
  });

  it("keeps enterRoom working while the session is live", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-live-session", 3600, "live-session");
    const alive = vi.fn(async () => true);
    const { socket } = await setup(new AviatorGame(), new FakeEventBus(), allowAll, alive);
    const limits = once<{ min: number; max: number }>(socket, AVIATOR_SERVER_EVENTS.getBetLimits);
    socket.emit("enterRoom", { token });
    expect(await limits).toEqual({ min: 1, max: 1000 });
    expect(alive).toHaveBeenCalledWith("user-live-session", "live-session");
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

  it("refuses a double-tapped stake while the first wallet debit is in flight", async () => {
    // openBets is only populated after the game call returns, so two frames in
    // the same tick both passed the old occupancy check and opened two bets
    // with two different random idempotency keys.
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-doubletap", 3600);
    const game = new AviatorGame();
    const place = game.placeBet.bind(game);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    game.placeBet = async (input) => {
      await gate;
      return place(input);
    };
    const { socket } = await setup(game);
    socket.emit("enterRoom", { token });
    await new Promise((r) => setTimeout(r, 30));

    const success = once(socket, AVIATOR_SERVER_EVENTS.success);
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });
    await new Promise((r) => setTimeout(r, 20));
    const error = once<{ index: string; message: string }>(socket, AVIATOR_SERVER_EVENTS.error);
    socket.emit("playBet", { type: "f", betAmount: 10, target: 2, auto: false });

    expect(await error).toMatchObject({ index: "f" });
    release();
    await success;
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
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
    // A caller-controlled display name can never select another player's rows;
    // only the gateway-supplied user id does.
    expect(handle.aviator.myInfoByName("someone-else", names[0]).data).toHaveLength(0);
    expect(handle.aviator.myInfoByName("someone-else", "user-auto").data).toHaveLength(1);

    // `my-info` is keyed by the display name the legacy client was given.
    const history = handle.aviator.myInfoByName(names[0]);
    expect(history.status).toBe(true);
    expect(history.data).toHaveLength(1);
    expect(history.data[0]).toMatchObject({ betAmount: 5, cashoutAt: 1.5, target: 1.5, cashouted: true });
    expect(history.data[0]).not.toHaveProperty("userId");
    expect(handle.aviator.topHistory("day").data).toHaveLength(1);
    expect(handle.aviator.topHistory("week").data).toEqual([]);
  });

  it("translates round lifecycle frames and publishes the last hand as previousHand", async () => {
    const token = makeToken(env.JWT_ACCESS_SECRET, "user-rounds", 3600);
    const { socket, bus } = await setup();
    // Do not guess that a 30 ms sleep means the connection snapshot has drained:
    // its initial BET can otherwise arrive just as this test starts listening.
    let markSnapshotReady!: () => void;
    const snapshotReady = new Promise<void>((resolve) => { markSnapshotReady = resolve; });
    const onSnapshot = (value: { GameState: string }): void => {
      if (value.GameState === "BET") markSnapshotReady();
    };
    socket.on(AVIATOR_SERVER_EVENTS.gameState, onSnapshot);
    socket.emit("enterRoom", { token });
    await snapshotReady;
    socket.off(AVIATOR_SERVER_EVENTS.gameState, onSnapshot);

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
});
