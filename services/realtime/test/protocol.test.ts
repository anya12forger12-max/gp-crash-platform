import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify from "fastify";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";
import type { RoundSnapshotPayload } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { buildRealtime, makeToken, type RealtimeHandle } from "../src/realtime.js";
import { PROTOCOL_EVENT, serverFrame, type ProtocolServerFrame } from "../src/protocol.js";
import { HttpGameClient, type BetPlaceResult, type GameClient } from "../src/game-client.js";

const env: RealtimeEnv = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  HEARTBEAT_MS: 60_000,
  STALE_SOCKET_MS: 120_000,
  LOG_LEVEL: "silent",
});

const snapshot: RoundSnapshotPayload = {
  roundId: "round-1",
  status: "waiting",
  serverSeedHash: "hash-only",
  startsAt: "2026-11-28T00:00:00.000Z",
  myBets: [{ betId: "b1", amount: "10", autoCashout: null, status: "placed", clientSeed: "cs", nonce: 1 }],
  recentHistory: [{ roundId: "old", status: "crashed", crashPoint: "2.10", serverSeedHash: "old-hash" }],
  limits: {
    minBet: "1",
    maxBet: "1000",
    maxPayout: "10000",
    autoCashoutMin: "1.01",
    autoCashoutMax: "1000",
  },
};

class FakeBus {
  streamHandler: ((e: EventEnvelope & { type: never }) => Promise<void> | void) | null = null;
  channels = new Map<string, (m: Record<string, unknown>) => void>();
  async subscribe(handler: (e: EventEnvelope & { type: never }) => Promise<void> | void) {
    this.streamHandler = handler;
    return async () => undefined;
  }
  async subscribeChannel(channel: string, handler: (m: Record<string, unknown>) => void) {
    this.channels.set(channel, handler);
    return async () => { this.channels.delete(channel); };
  }
  async publishChannel(channel: string, message: Record<string, unknown>) {
    this.channels.get(channel)?.(message);
  }
  async ping() { return true; }
  async close() { /* noop */ }
  asBus(): EventBus { return this as unknown as EventBus; }
}

class Game implements GameClient {
  calls: Array<{ kind: string; input: unknown }> = [];
  next: BetPlaceResult = { ok: true, betId: "bet-1", amount: "10", balance: "90" };
  async getSnapshot(): Promise<RoundSnapshotPayload | null> { return snapshot; }
  async placeBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "place", input });
    return this.next;
  }
  async cashoutBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cashout", input });
    return { ok: true, betId: (input as { betId: string }).betId, amount: "25", balance: "115", multiplier: "2.50" };
  }
  async cancelBet(input: unknown): Promise<BetPlaceResult> {
    this.calls.push({ kind: "cancel", input });
    return { ok: true, betId: (input as { betId: string }).betId, amount: "10", balance: "100" };
  }
  startAutoSession?: (input: {
    userId: string;
    panel: string;
    amount: string;
    autoCashout?: string;
    rounds: number;
    stopRules: Record<string, string>;
  }) => Promise<{ ok: true; session: Record<string, unknown> } | { ok: false; reason: string; code?: string } | null>;
  stopAutoSession?: (input: {
    userId: string;
    panel: string;
    sessionId: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string; code?: string } | null>;
}

let http: { server: HttpServer };
let bus: FakeBus;
let game: Game;
let handle: RealtimeHandle;
let sockets: ClientSocket[];

const walletFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.includes("/internal/wallet/balances/")) {
    return new Response(JSON.stringify({ data: { balance: "123.00000000" } }), { status: 200 });
  }
  return new Response("{}", { status: 404 });
};

beforeEach(async () => {
  bus = new FakeBus();
  game = new Game();
  http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  handle = buildRealtime({
    env,
    game,
    eventBus: bus.asBus(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    httpServer: http.server,
    fetchImpl: walletFetch,
    checkResponsibleGaming: async () => ({ allowed: true }),
    sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice(8) : null) },
  });
  await new Promise<void>((r) => http.server.listen(0, r));
  sockets = [];
});

afterEach(async () => {
  for (const socket of sockets) socket.disconnect();
  await handle.shutdown();
  await new Promise<void>((r) => http.server.close(() => r()));
});

function connect(): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const port = (http.server.address() as { port: number }).port;
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: makeToken(env.JWT_ACCESS_SECRET, "user-p") },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function request(socket: ClientSocket, frame: Record<string, unknown>, ms = 3000): Promise<ProtocolServerFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply for ${String(frame.t)}`)), ms);
    socket.emit(PROTOCOL_EVENT, frame, (reply: ProtocolServerFrame) => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
}

function stream(type: string, payload: Record<string, unknown>): void {
  bus.streamHandler!({ id: "e", type, publishedAt: "", payload } as never);
}

describe("Aviator JSON envelope protocol", () => {
  it("mirrors PDF fields at the top level without letting payload rewrite the envelope", () => {
    const frame = serverFrame(
      "bet_err",
      { reason: "stake refused", code: "LIMIT", t: "hijack", reqId: "hijack", ok: true },
      "req-1",
      false,
    );
    expect(frame).toMatchObject({
      t: "bet_err",
      reqId: "req-1",
      ok: false,
      reason: "stake refused",
      message: "stake refused",
      code: "LIMIT",
    });
    expect((frame.data as Record<string, unknown>).reason).toBe("stake refused");
  });

  it("serves a full private snapshot and never includes a raw seed", async () => {
    const socket = await connect();
    const reply = await request(socket, { t: "snapshot", reqId: "snap-1" });
    expect(reply.t).toBe("snapshot");
    expect(reply.reqId).toBe("snap-1");
    expect(reply.ok).toBeUndefined();
    const data = reply.data as Record<string, unknown>;
    expect(data.serverTime).toEqual(expect.any(Number));
    expect(data.round).toMatchObject({ roundId: "round-1", status: "waiting", serverSeedHash: "hash-only" });
    expect(data.balance).toBe("123.00000000");
    expect(data.myBets).toHaveLength(1);
    expect(data.history).toHaveLength(1);
    expect(data.limits).toMatchObject({ minBet: "1", maxBet: "1000" });

    // PDF v1 fields are mirrored at the top level of the same frame.
    expect(reply.serverTime).toEqual(expect.any(Number));
    expect(reply.round).toMatchObject({
      id: "round-1",
      state: "BETTING",
      seedHash: "hash-only",
      bettingEndsAt: expect.any(Number),
    });
    expect(reply.balance).toEqual({ amount: "123.00000000", currency: "COIN" });
    expect(reply.history).toEqual(["2.10"]);
    expect(reply.limits).toMatchObject({ minBet: "1", maxBet: "1000", maxWin: "10000" });

    // Only the commitment belongs in the live round. A raw server seed never
    // appears here, even though the player's own settled bets carry their salt.
    const round = JSON.stringify(data.round);
    expect(round).not.toContain("serverSeed\":");
    expect(round).not.toContain("clientSeed\":");
    expect(round).not.toContain("nonce");
  });

  it("maps canonical stream events and reveals fairness only on crash", async () => {
    const socket = await connect();
    const frames: ProtocolServerFrame[] = [];
    socket.on(PROTOCOL_EVENT, (frame: ProtocolServerFrame) => frames.push(frame));

    stream("round.waiting", {
      roundId: "r1",
      serverSeedHash: "hash-r1",
      startsAt: "2026-12-03T00:00:05.000Z",
    });
    stream("round.started", { roundId: "r1", startedAt: "2026-12-03T00:00:05.000Z" });
    bus.channels.get("round.tick")!({ roundId: "r1", multiplier: "1.25", elapsedMs: 120 });
    stream("round.crashed", { roundId: "r1", crashPoint: "1.25" });
    await new Promise<void>((r) => setTimeout(r, 40));

    expect(frames.map((f) => f.t)).toEqual(expect.arrayContaining(["round_start", "betting_closed", "tick", "crash"]));
    const start = frames.find((f) => f.t === "round_start")!;
    expect(start).toMatchObject({
      roundId: "r1",
      seedHash: "hash-r1",
      bettingEndsAt: expect.any(Number),
    });
    const closed = frames.find((f) => f.t === "betting_closed")!;
    expect(closed).toMatchObject({ roundId: "r1", flightStart: expect.any(Number) });
    const tick = frames.find((f) => f.t === "tick")!;
    expect(tick).toMatchObject({ roundId: "r1", mult: "1.25" });
    const crash = frames.find((f) => f.t === "crash")!;
    expect(crash).toMatchObject({ roundId: "r1", crashPoint: "1.25", mult: "1.25" });
    // The commitment hash is public from betting-open; the raw seed is not.
    expect(JSON.stringify(frames)).not.toContain('"serverSeed":"');
    expect(JSON.stringify(frames)).not.toContain('"seed":"');
    expect(JSON.stringify(frames)).not.toContain("nonce");

    // Even a malformed crash event that wrongly carries seed material must not
    // leak it: the crash frame is deliberately outcome-only.
    stream("round.crashed", {
      roundId: "r2",
      crashPoint: "3.00",
      serverSeedHash: "commitment-hash",
      serverSeed: "must-not-leak",
      clientSeed: "client-seed",
      nonce: "7",
    });
    await new Promise<void>((r) => setTimeout(r, 40));
    expect(JSON.stringify(frames)).not.toContain("must-not-leak");
    expect(JSON.stringify(frames)).not.toContain("client-seed");

    // The reveal arrives only after settlement and is the authoritative crash
    // frame carrying the full verification tuple.
    stream("round.revealed", {
      roundId: "r2",
      crashPoint: "3.00",
      serverSeedHash: "commitment-hash",
      serverSeed: "revealed-seed",
      clientSeed: "client-seed",
      nonce: 7,
    });
    await new Promise<void>((r) => setTimeout(r, 40));
    const revealed = frames.filter((f) => f.t === "crash").at(-1)!;
    expect(revealed.data).toMatchObject({
      serverSeedHash: "commitment-hash",
      serverSeed: "revealed-seed",
      clientSeed: "client-seed",
      nonce: 7,
      crashPoint: "3.00",
    });
  });

  it("translates a bet envelope and replays a repeated reqId without a second bet", async () => {
    const socket = await connect();
    const reqId = "11111111-1111-4111-8111-111111111111";
    const frame = {
      t: "bet",
      reqId,
      roundId: "round-1",
      amount: "10",
      idempotencyKey: reqId,
    };
    const first = await request(socket, frame);
    expect(first.t).toBe("bet_ok");
    expect(first.ok).toBe(true);
    expect((first.data as Record<string, unknown>).betId).toBe("bet-1");
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);

    const replay = await request(socket, frame);
    expect(replay.t).toBe("bet_ok");
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
  });

  it("never uses a non-UUID reqId as the money idempotency key", async () => {
    const socket = await connect();
    await request(socket, { t: "bet", reqId: "corr-1", roundId: "round-1", amount: "10" });
    const placed = game.calls.find((c) => c.kind === "place")!;
    const input = placed.input as { idempotencyKey: string };
    // Same shape as the game service's deterministic UUID: stable SHA-256
    // prefix laid out in UUID groups, but not necessarily version 4.
    expect(input.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(input.idempotencyKey).not.toBe("corr-1");
  });

  it("translates cash-out, cancel, ping and falls back silently for undeployed auto sessions", async () => {
    const socket = await connect();
    const pong = await request(socket, { t: "ping", reqId: "p1", ts: 12345 });
    expect(pong.t).toBe("pong");
    expect(pong).toMatchObject({ ts: 12345, serverTime: expect.any(Number) });

    const cashout = await request(socket, { t: "cashout", reqId: "c1", betId: "bet-1" });
    expect(cashout.t).toBe("cashout_ok");
    expect(cashout).toMatchObject({ betId: "bet-1", payout: "25", mult: "2.50" });
    const cancel = await request(socket, { t: "cancel_bet", reqId: "x1", betId: "bet-1" });
    expect(cancel.t).toBe("cancel_ok");
    expect(game.calls.map((c) => c.kind)).toEqual(["cashout", "cancel"]);

    // Game has no auto-session methods in this build: no reply means the web
    // bridge times out and uses the REST route instead of reporting a failure.
    await expect(request(socket, { t: "auto_start", reqId: "a1", panel: "f", amount: "10" }, 80)).rejects.toThrow();
  });

  it("accepts both envelope shapes and forwards the web auto-session body", async () => {
    const socket = await connect();
    const nested = await request(socket, {
      t: "bet",
      reqId: "22222222-2222-4222-8222-222222222222",
      data: {
        roundId: "round-1",
        amount: "10",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
      },
    });
    expect(nested.t).toBe("bet_ok");
    expect(nested.reqId).toBe("22222222-2222-4222-8222-222222222222");
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);

    const stopRules = { singleWinAbove: "20", balanceBelow: "50", totalLossLimit: "100" };
    game.startAutoSession = async (input) => {
      game.calls.push({ kind: "auto_start", input });
      return {
        ok: true,
        session: { id: "session-1", panel: input.panel, status: "active", amount: input.amount, roundsLeft: input.rounds },
      };
    };
    game.stopAutoSession = async (input) => {
      game.calls.push({ kind: "auto_stop", input });
      return { ok: true };
    };

    const started = await request(socket, {
      t: "auto_start",
      reqId: "auto-1",
      panel: "f",
      amount: "10",
      rounds: 5,
      stopRules,
      autoCashout: "2.00",
    });
    expect(["auto_start", "auto_started", "auto_start_ok"]).toContain(started.t);
    expect(started.reqId).toBe("auto-1");
    expect(started.ok).toBe(true);
    expect((started.data as Record<string, unknown>).session).toMatchObject({ id: "session-1" });
    expect(game.calls.find((c) => c.kind === "auto_start")!.input).toMatchObject({
      userId: "user-p",
      panel: "f",
      amount: "10",
      rounds: 5,
      autoCashout: "2.00",
      stopRules,
    });

    const stopped = await request(socket, { t: "auto_stop", reqId: "auto-2", panel: "f", id: "session-1" });
    expect(["auto_stop", "auto_stopped", "auto_stop_ok"]).toContain(stopped.t);
    expect(stopped.reqId).toBe("auto-2");
    expect(game.calls.find((c) => c.kind === "auto_stop")!.input).toMatchObject({
      userId: "user-p",
      panel: "f",
      sessionId: "session-1",
    });
  });

  it("forwards auto sessions to the game REST contract", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const rest = new HttpGameClient(env, async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const session = { id: "session-9", panel: "f", status: "active" };
      return new Response(JSON.stringify({ data: { session } }), { status: 200 });
    });

    const started = await rest.startAutoSession!({
      userId: "user-p",
      panel: "f",
      amount: "10",
      rounds: 3,
      autoCashout: "2.00",
      stopRules: { balanceBelow: "50", singleWinAbove: "20", totalLossLimit: "100" },
    });
    expect(started).toMatchObject({ ok: true, session: { id: "session-9" } });
    const startCall = calls.at(-1)!;
    expect(startCall.url).toBe(`${env.GAME_URL}/v1/games/crash/auto-sessions`);
    expect(startCall.init.headers).toMatchObject({ "x-user-id": "user-p", "x-service-token": env.SERVICE_TOKEN });
    expect(JSON.parse(String(startCall.init.body))).toEqual({
      panel: "f",
      amount: "10",
      autoCashout: "2.00",
      rounds: 3,
      stopRules: { balanceBelow: "50", singleWinAbove: "20", totalLossLimit: "100" },
    });

    expect(await rest.stopAutoSession!({ userId: "user-p", panel: "f", sessionId: "session-9" })).toEqual({ ok: true });
    const stopCall = calls.at(-1)!;
    expect(stopCall.url).toBe(`${env.GAME_URL}/v1/games/crash/auto-sessions/session-9/stop`);
    expect(stopCall.init.headers).toMatchObject({ "x-user-id": "user-p" });

    const unavailable = new HttpGameClient(env, async () => new Response("{}", { status: 404 }));
    expect(await unavailable.startAutoSession!({
      userId: "user-p", panel: "f", amount: "10", rounds: 1, stopRules: {},
    })).toBeNull();
  });

  it("honours a nested reqId and derives a distinct money key for each bet", async () => {
    const socket = await connect();
    const ids = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"];
    for (const reqId of ids) {
      const reply = await request(socket, {
        t: "bet",
        data: { reqId, roundId: "round-1", amount: "10" },
      });
      expect(reply.reqId).toBe(reqId);
      expect(reply.t).toBe("bet_ok");
    }
    const placed = game.calls.filter((c) => c.kind === "place");
    expect(placed).toHaveLength(2);
    const keys = placed.map((c) => (c.input as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("forwards an explicit UUID key when no reqId is present and refuses keyless bets", async () => {
    const socket = await connect();
    const key = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    expect((await request(socket, { t: "bet", roundId: "round-1", amount: "10", idempotencyKey: key })).t).toBe("bet_ok");
    expect((game.calls.find((c) => c.kind === "place")!.input as { idempotencyKey: string }).idempotencyKey).toBe(key);

    const refused = await request(socket, { t: "bet", roundId: "round-1", amount: "10" });
    expect(refused.t).toBe("bet_err");
    expect(refused.ok).toBe(false);
    // A refusal never reaches Game, and never mints a second wager.
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
  });

  it("reads a fresh snapshot on every request instead of replaying a cached frame", async () => {
    const socket = await connect();
    let current = snapshot;
    game.getSnapshot = async () => current;
    const first = await request(socket, { t: "snapshot", reqId: "snap-a" });
    expect((first.data as { round: { roundId: string } }).round.roundId).toBe("round-1");
    current = { ...snapshot, roundId: "round-2", status: "running" };
    const second = await request(socket, { t: "snapshot", reqId: "snap-b" });
    expect((second.data as { round: { roundId: string; status: string } }).round).toMatchObject({
      roundId: "round-2",
      status: "running",
    });
  });

  it("emits an idle snapshot on connect when no round is live", async () => {
    game.getSnapshot = async () => null;
    const port = (http.server.address() as { port: number }).port;
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: makeToken(env.JWT_ACCESS_SECRET, "user-p") },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    const frame = await new Promise<ProtocolServerFrame>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("idle snapshot timeout")), 3000);
      socket.once(PROTOCOL_EVENT, (value: ProtocolServerFrame) => { clearTimeout(timer); resolve(value); });
      socket.once("connect_error", (err: Error) => { clearTimeout(timer); reject(err); });
    });
    expect(frame.t).toBe("snapshot");
    const data = frame.data as { round: { roundId: string | null; status: string }; balance: string };
    expect(data.round).toMatchObject({ roundId: null, status: "idle" });
    expect(data.balance).toBe("123.00000000");
    expect(frame).toMatchObject({
      round: { id: null, state: "IDLE" },
      balance: { amount: "123.00000000", currency: "COIN" },
    });
  });

  it("does not replay a successful ack for an auto-session request that never answered", async () => {
    const socket = await connect();
    const attempts = vi.fn(async () => null);
    game.startAutoSession = attempts;
    const frame = { t: "auto_start", reqId: "auto-noop", panel: "f", amount: "10", rounds: 1 };
    await expect(request(socket, frame, 80)).rejects.toThrow();
    await expect(request(socket, frame, 80)).rejects.toThrow();
    // The placeholder must be forgotten: a retry reaches Game again rather
    // than being handed the initial `{ ok: true }` cache entry.
    expect(attempts).toHaveBeenCalledTimes(2);
  });
});
