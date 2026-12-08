import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";
import { aviatorServerFrameSchema } from "@gp/shared-types";

import { AVIATOR_V1_FRAME_EVENT } from "../src/aviator-v1.js";
import { PROTOCOL_EVENT } from "../src/protocol.js";
import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { buildRealtime, makeToken, type RealtimeOptions } from "../src/realtime.js";
import type { GameClient, BetPlaceResult } from "../src/game-client.js";

const env: RealtimeEnv = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  AUTH_URL: "http://localhost:3001",
  WALLET_URL: "http://localhost:3002",
  AVIATOR_MIN_BET: "10",
  AVIATOR_MAX_BET: "500",
  AVIATOR_CURRENCY: "INR",
  AVIATOR_HISTORY_MAX: 5,
  HEARTBEAT_MS: 60_000,
  STALE_SOCKET_MS: 120_000,
  LOG_LEVEL: "silent",
});

const ROUND_ID = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const BET_ID = "0f478d8a-4d6a-4b4f-9f0d-61fba6c0d4e1";

const silentLogger = {
  info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined,
};

/** Same bus/game seams as the existing socket suites: no Redis, no HTTP stack. */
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

class V1Game implements GameClient {
  calls: Array<{ kind: string; input: unknown }> = [];
  cashoutResult: BetPlaceResult = {
    ok: true,
    betId: BET_ID,
    amount: "25.00000000",
    balance: "115.00000000",
    multiplier: "1.94",
  };

  async getCurrentRound() {
    return {
      roundId: ROUND_ID,
      status: "waiting" as const,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      serverSeedHash: "a".repeat(64),
    };
  }
  async placeBet(input: { userId: string; roundId: string; amount: string; autoCashout?: string; idempotencyKey: string }): Promise<BetPlaceResult> {
    this.calls.push({ kind: "place", input });
    return { ok: true, betId: BET_ID, amount: input.amount, balance: "90.00000000" };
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

/** Wallet read on connect; every other URL is irrelevant to this suite. */
const walletFetch = vi.fn(async (url: string | URL | Request) => {
  const target = String(url);
  if (target.includes("/internal/wallet/balances/")) {
    return new Response(JSON.stringify({ data: { balance: "1500.00000000" } }), { status: 200 });
  }
  return new Response("{}", { status: 200 });
}) as unknown as typeof fetch;

type Frame = Record<string, unknown> & { t: string };
type RgCheck = NonNullable<RealtimeOptions["checkResponsibleGaming"]>;
const allowAll: RgCheck = async () => ({ allowed: true });

function makeHandle(
  game = new V1Game(),
  bus = new FakeEventBus(),
  checkRg: RgCheck = allowAll,
  envOverride: RealtimeEnv = env,
) {
  const http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  const handle = buildRealtime({
    env: envOverride,
    game,
    eventBus: bus.asBus(),
    logger: silentLogger,
    httpServer: http.server,
    fetchImpl: walletFetch,
    checkResponsibleGaming: checkRg,
  });
  return { handle, bus, game, http };
}

async function listen(http: { server: HttpServer }): Promise<number> {
  await new Promise<void>((r) => http.server.listen(0, r));
  const addr = http.server.address();
  return typeof addr === "object" && addr ? addr.port : 0;
}

/**
 * Register the frame listener before `connect` resolves: the snapshot is sent
 * on connection, so a listener attached afterwards would miss it.
 */
function connectV1(port: number, userId = "user-v1") {
  return new Promise<{ socket: ClientSocket; frames: Frame[]; first: Promise<Frame>; firstEvent: Promise<string> }>((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      query: { v: "1" },
      auth: { token: makeToken(env.JWT_ACCESS_SECRET, userId) },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    const frames: Frame[] = [];
    let resolveFirst!: (f: Frame) => void;
    let resolveEvent!: (name: string) => void;
    const first = new Promise<Frame>((r) => { resolveFirst = r; });
    const firstEvent = new Promise<string>((r) => { resolveEvent = r; });
    let seen = false;
    socket.onAny((name: string, payload: unknown) => {
      if (!seen && name === AVIATOR_V1_FRAME_EVENT) {
        seen = true;
        resolveFirst(payload as Frame);
        resolveEvent(name);
      }
    });
    socket.on(AVIATOR_V1_FRAME_EVENT, (payload: Frame) => { frames.push(payload); });
    const timer = setTimeout(() => reject(new Error("v1 connect timeout")), 4000);
    socket.on("connect", () => { clearTimeout(timer); resolve({ socket, frames, first, firstEvent }); });
    socket.on("connect_error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

function connectCanonical(port: number, userId = "user-canonical"): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: makeToken(env.JWT_ACCESS_SECRET, userId) },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => reject(new Error("canonical connect timeout")), 4000);
    socket.on("connect", () => { clearTimeout(timer); resolve(socket); });
    socket.on("connect_error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

function waitForFrame(socket: ClientSocket, match: (f: Frame) => boolean, count = 1, ms = 2000): Promise<Frame[]> {
  return new Promise((resolve, reject) => {
    const found: Frame[] = [];
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${count} matching frame(s)`)), ms);
    socket.on(AVIATOR_V1_FRAME_EVENT, (frame: Frame) => {
      if (match(frame)) {
        found.push(frame);
        if (found.length >= count) { clearTimeout(timer); resolve(found); }
      }
    });
  });
}

function pause(ms = 40): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function emitEvent(bus: FakeEventBus, type: string, payload: Record<string, unknown>) {
  await bus.streamHandler!({
    id: `${type}-${Math.random()}`,
    type,
    publishedAt: new Date().toISOString(),
    payload,
  } as EventEnvelope);
}

describe("Aviator ?v=1 socket dialect", () => {
  let sockets: ClientSocket[] = [];
  let closers: Array<() => Promise<void>> = [];

  beforeEach(() => { sockets = []; closers = []; });
  afterEach(async () => {
    sockets.forEach((s) => s.disconnect());
    await Promise.all(closers.map((close) => close()));
  });

  async function setup(
    game = new V1Game(),
    bus = new FakeEventBus(),
    checkRg: RgCheck = allowAll,
    envOverride: RealtimeEnv = env,
  ) {
    const made = makeHandle(game, bus, checkRg, envOverride);
    const port = await listen(made.http);
    closers.push(async () => {
      made.handle.io.close();
      await new Promise<void>((r) => made.http.server.close(() => r()));
    });
    return { ...made, port };
  }

  it("sends a complete snapshot before any other frame, without leaking the crash point", async () => {
    const { port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const first = await client.first;
    expect(await client.firstEvent).toBe(AVIATOR_V1_FRAME_EVENT);
    expect(first.t).toBe("snapshot");
    expect(first.serverTime).toEqual(expect.any(Number));
    expect(first.round).toMatchObject({ id: ROUND_ID, state: "BETTING", seedHash: "a".repeat(64) });
    expect(first.round).not.toHaveProperty("crashPoint");
    expect(first.balance).toEqual({ amount: "1500.00000000", currency: "INR" });
    expect(first.myBets).toEqual([]);
    expect(first.history).toEqual([]);
    expect(first.limits).toEqual({ minBet: "10.00000000", maxBet: "500.00000000", maxWin: "1000000.00000000" });
    expect(aviatorServerFrameSchema.safeParse(first).success).toBe(true);

    let canonicalGreeting = false;
    client.socket.on("connection:ready", () => { canonicalGreeting = true; });
    await pause();
    expect(canonicalGreeting).toBe(false);
  });

  it("never presents a previous round's commitment as the current one", async () => {
    const otherRound = "11111111-1111-4111-8111-111111111111";
    const game = new V1Game();
    game.getCurrentRound = async () => ({
      roundId: otherRound,
      status: "waiting",
      startsAt: new Date(Date.now() + 5000).toISOString(),
    }) as any;
    const { bus, port } = await setup(game);
    await emitEvent(bus, "round.waiting", {
      roundId: ROUND_ID, serverSeedHash: "previous-round-hash",
      startsAt: new Date(Date.now() + 1000).toISOString(),
    });
    const client = await connectV1(port);
    sockets.push(client.socket);

    const first = await client.first;
    expect(first.round).toMatchObject({ id: otherRound, state: "BETTING", seedHash: "pending" });
    expect(first.round).not.toMatchObject({ seedHash: "previous-round-hash" });
  });

  it("echoes reqId in bet_ok and emits the resulting balance", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const ok = waitForFrame(client.socket, (f) => f.t === "bet_ok");
    const balance = waitForFrame(client.socket, (f) => f.t === "balance");
    client.socket.emit("bet", {
      t: "bet", reqId: "req-bet-1", panel: 1, amount: "10.00000000", autoCashout: "2.50",
    });

    const [betOk] = await ok;
    const [balanceFrame] = await balance;
    expect(betOk).toMatchObject({
      t: "bet_ok", reqId: "req-bet-1", betId: BET_ID, panel: 1, amount: "10.00000000", balance: "90.00000000",
    });
    expect(aviatorServerFrameSchema.safeParse(betOk).success).toBe(true);
    expect(balanceFrame).toMatchObject({ t: "balance", amount: "90.00000000", currency: "INR" });
    expect(game.calls).toHaveLength(1);
    expect(game.calls[0]).toMatchObject({ kind: "place", input: { roundId: ROUND_ID, amount: "10.00000000", autoCashout: "2.50000000", panel: "f" } });
  });

  it("replays the first response for a repeated reqId without calling GameClient twice", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const replies = waitForFrame(client.socket, (f) => f.t === "bet_ok" && f.reqId === "req-dup", 2);
    const message = { t: "bet", reqId: "req-dup", panel: 2, amount: "20.00000000" };
    client.socket.emit("bet", message);
    client.socket.emit("bet", message);

    const [first, second] = await replies;
    expect(second).toEqual(first);
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
    expect(game.calls[0]).toMatchObject({ kind: "place", input: { panel: "s" } });
  });

  it("keeps a secondary-panel bet on the ack and the reconnect snapshot", async () => {
    const { port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const ok = waitForFrame(client.socket, (f) => f.t === "bet_ok" && f.reqId === "panel-2");
    client.socket.emit("bet", { t: "bet", reqId: "panel-2", panel: 2, amount: "10.00000000" });
    const [betOk] = await ok;
    expect(betOk).toMatchObject({ panel: 2, betId: BET_ID });
    expect(aviatorServerFrameSchema.safeParse(betOk).success).toBe(true);

    client.socket.disconnect();
    const reopened = await connectV1(port);
    sockets.push(reopened.socket);
    const snapshot = await reopened.first;
    expect((snapshot.myBets as Array<Record<string, unknown>>)[0]).toMatchObject({
      betId: BET_ID,
      panel: 2,
      status: "placed",
    });
    expect(aviatorServerFrameSchema.safeParse(snapshot).success).toBe(true);
  });

  it("enforces a combined per-player per-round stake limit across both panels", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const firstOk = waitForFrame(client.socket, (f) => f.t === "bet_ok" && f.reqId === "panel-1");
    client.socket.emit("bet", { t: "bet", reqId: "panel-1", panel: 1, amount: "300.00000000" });
    expect((await firstOk)[0]).toMatchObject({ t: "bet_ok", panel: 1, amount: "300.00000000" });

    // The second panel would take the player to 600 over the 500 per-round cap.
    const err = waitForFrame(client.socket, (f) => f.t === "bet_err" && f.reqId === "panel-2");
    client.socket.emit("bet", { t: "bet", reqId: "panel-2", panel: 2, amount: "300.00000000" });
    expect((await err)[0]).toMatchObject({ t: "bet_err", code: "BET_LIMIT_EXCEEDED" });
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
  });

  it("serialises concurrent bets so racing intents cannot exceed the combined cap", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    // Two distinct reqIds at exactly the cap. Before the per-player/round lock,
    // both handlers evaluated stakedThisRound() before either async debit
    // recorded its bet and both were accepted (combined 1000 over a 500 cap).
    const outcomes = waitForFrame(
      client.socket,
      (f) => (f.t === "bet_ok" || f.t === "bet_err") && (f.reqId === "race-1" || f.reqId === "race-2"),
      2,
    );
    client.socket.emit("bet", { t: "bet", reqId: "race-1", panel: 1, amount: "500.00000000" });
    client.socket.emit("bet", { t: "bet", reqId: "race-2", panel: 2, amount: "500.00000000" });

    const frames = await outcomes;
    expect(frames.filter((f) => f.t === "bet_ok")).toHaveLength(1);
    expect(frames.filter((f) => f.t === "bet_err")).toHaveLength(1);
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(1);
  });

  it("runs server-owned auto bets through the normal bet path and applies stop rules", async () => {
    const { game, bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const armed = waitForFrame(client.socket, (f) => f.t === "ok" && f.reqId === "auto-arm");
    client.socket.emit("auto_start", {
      t: "auto_start", reqId: "auto-arm", panel: 2, amount: "20.00000000", rounds: 3,
      stopRules: { singleWinAbove: "100.00000000" },
    });
    await armed;

    // A new BETTING phase arms the session; the server places the stake itself.
    const placed = waitForFrame(client.socket, (f) => f.t === "bet_ok" && f.panel === 2 && f.amount === "20.00000000");
    await emitEvent(bus, "round.waiting", {
      roundId: ROUND_ID, serverSeedHash: "abc123", startsAt: new Date(Date.now() + 5000).toISOString(),
    });
    expect((await placed)[0]).toMatchObject({ panel: 2, amount: "20.00000000" });
    const place = game.calls.find((c) => c.kind === "place");
    expect(place).toBeDefined();
    const input = place!.input as { idempotencyKey: string; roundId: string; autoCashout?: string };
    expect(input.roundId).toBe(ROUND_ID);
    expect(input.idempotencyKey).toContain("auto:");
    expect(input.idempotencyKey).toContain(ROUND_ID);

    // A win above the threshold stops the session before the next round.
    const stopped = waitForFrame(client.socket, (f) => f.t === "auto_stopped" && f.reason === "SINGLE_WIN_ABOVE");
    await emitEvent(bus, "bet.settled", {
      betId: BET_ID, userId: "user-v1", username: "player", roundId: ROUND_ID,
      game: "crash", amount: "20.00000000", multiplier: "6.00", payout: "120.00000000",
      status: "cashed_out",
    });
    expect((await stopped)[0]).toMatchObject({ t: "auto_stopped", panel: 2, reason: "SINGLE_WIN_ABOVE" });
  });

  it("stops auto betting on disconnect so no unattended stake is ever placed", async () => {
    const { game, bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    client.socket.emit("auto_start", {
      t: "auto_start", reqId: "auto-disc", panel: 1, amount: "10.00000000", rounds: 5, stopRules: {},
    });
    await pause();
    client.socket.disconnect();
    // Socket.io delivers `disconnect` to the server asynchronously; give the
    // handler a moment to stop the session before the next round opens.
    await pause(60);

    await emitEvent(bus, "round.waiting", {
      roundId: ROUND_ID, serverSeedHash: "abc123", startsAt: new Date(Date.now() + 5000).toISOString(),
    });
    await pause(60);
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(0);
  });

  it("pays the server multiplier on cashout, not the last displayed tick", async () => {
    const { game, bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const tick = waitForFrame(client.socket, (f) => f.t === "tick");
    bus.channelHandler!({ roundId: ROUND_ID, multiplier: "9.99", elapsedMs: 4200 });
    expect((await tick)[0]).toMatchObject({ t: "tick", mult: "9.99" });

    const done = waitForFrame(client.socket, (f) => f.t === "cashout_ok");
    client.socket.emit("cashout", { t: "cashout", reqId: "req-cash-out", betId: BET_ID });
    const [frame] = await done;
    expect(frame).toMatchObject({
      t: "cashout_ok", reqId: "req-cash-out", betId: BET_ID, mult: "1.94", payout: "25.00000000", balance: "115.00000000",
    });
    expect(aviatorServerFrameSchema.safeParse(frame).success).toBe(true);
    expect(game.calls.filter((c) => c.kind === "cashout")).toHaveLength(1);
  });

  it("does not call a losing settlement a successful cash-out", async () => {
    const { bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const cashouts: Frame[] = [];
    const feeds: Frame[] = [];
    client.socket.on(AVIATOR_V1_FRAME_EVENT, (frame: Frame) => {
      if (frame.t === "cashout_ok") cashouts.push(frame);
      if (frame.t === "feed") feeds.push(frame);
    });
    await emitEvent(bus, "bet.settled", {
      betId: BET_ID, userId: "user-v1", username: "player", roundId: ROUND_ID,
      game: "crash", amount: "20.00000000", multiplier: "2.05", payout: "0",
      status: "lost",
    });
    await pause(80);
    expect(cashouts).toEqual([]);
    expect(feeds.some((frame) => Array.isArray(frame.list))).toBe(true);
  });

  it("uses reference bet states and accepts both panel encodings in reconnect snapshots", async () => {
    const { bus, port } = await setup();
    const won = await connectV1(port, "user-won");
    const lost = await connectV1(port, "user-lost");
    const voided = await connectV1(port, "user-void");
    sockets.push(won.socket, lost.socket, voided.socket);

    for (const [client, reqId] of [[won, "place-won"], [lost, "place-lost"], [voided, "place-void"]] as const) {
      const ok = waitForFrame(client.socket, (f) => f.t === "bet_ok" && f.reqId === reqId);
      client.socket.emit("bet", { t: "bet", reqId, panel: 1, amount: "10.00000000" });
      await ok;
    }

    const cancelled = waitForFrame(voided.socket, (f) => f.t === "ok" && f.reqId === "cancel-void");
    voided.socket.emit("cancel_bet", { t: "cancel_bet", reqId: "cancel-void", betId: BET_ID });
    await cancelled;

    // The platform's internal settled vocabulary is not the reference one.
    await emitEvent(bus, "bet.settled", {
      betId: BET_ID, userId: "user-won", username: "player", roundId: ROUND_ID,
      game: "crash", amount: "10.00000000", multiplier: "2.00", payout: "20.00000000",
      status: "cashed_out",
    });
    await emitEvent(bus, "round.crashed", { roundId: ROUND_ID, crashPoint: "2.05" });
    // A bet.placed event from a canonical/legacy path carries f/s, not 1/2.
    await emitEvent(bus, "bet.placed", {
      betId: randomUUID(), userId: "user-event", username: "player", roundId: ROUND_ID,
      game: "crash", amount: "5.00000000", panel: "s",
    });
    await pause();

    won.socket.disconnect();
    lost.socket.disconnect();
    voided.socket.disconnect();

    const reopened = await Promise.all([
      connectV1(port, "user-won"),
      connectV1(port, "user-lost"),
      connectV1(port, "user-void"),
      connectV1(port, "user-event"),
    ]);
    for (const client of reopened) sockets.push(client.socket);
    const [wonSnapshot, lostSnapshot, voidSnapshot, eventSnapshot] = await Promise.all(reopened.map((client) => client.first));
    expect((wonSnapshot!.myBets as Array<Record<string, unknown>>)[0]).toMatchObject({ betId: BET_ID, status: "won" });
    expect((lostSnapshot!.myBets as Array<Record<string, unknown>>)[0]).toMatchObject({ betId: BET_ID, status: "lost" });
    expect((voidSnapshot!.myBets as Array<Record<string, unknown>>)[0]).toMatchObject({ betId: BET_ID, status: "void" });
    expect((eventSnapshot!.myBets as Array<Record<string, unknown>>)[0]).toMatchObject({ panel: 2, status: "placed" });
    expect(aviatorServerFrameSchema.safeParse(wonSnapshot).success).toBe(true);
    expect(aviatorServerFrameSchema.safeParse(lostSnapshot).success).toBe(true);
    expect(aviatorServerFrameSchema.safeParse(voidSnapshot).success).toBe(true);
    expect(aviatorServerFrameSchema.safeParse(eventSnapshot).success).toBe(true);
  });

  it("coalesces feed events and caps one batch at 50", async () => {
    const { bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const feeds: Frame[] = [];
    client.socket.on(AVIATOR_V1_FRAME_EVENT, (frame: Frame) => {
      if (frame.t === "feed") feeds.push(frame);
    });
    for (let i = 0; i < 60; i += 1) {
      void emitEvent(bus, "bet.placed", {
        betId: randomUUID(), userId: "feed-user", username: "player", roundId: ROUND_ID,
        game: "crash", amount: "1.00000000",
      });
    }
    await pause(120);
    expect(feeds.map((frame) => (frame.list as unknown[]).length)).toEqual([50, 10]);
  });

  it("emits a server-owned reality-check reminder on the opt-in socket", async () => {
    const quickEnv = realtimeEnvSchema.parse({ ...env, AVIATOR_REALITY_CHECK_MS: 60 });
    const { port } = await setup(new V1Game(), new FakeEventBus(), allowAll, quickEnv);
    const client = await connectV1(port);
    sockets.push(client.socket);

    const reminder = waitForFrame(client.socket, (f) => f.t === "reality_check");
    const [frame] = await reminder;
    expect(frame).toMatchObject({ t: "reality_check" });
    expect(frame!.elapsedMs).toEqual(expect.any(Number));
    expect(aviatorServerFrameSchema.safeParse(frame).success).toBe(true);
  });

  it("answers ping with pong and echoes ts plus server time", async () => {
    const { port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const pong = waitForFrame(client.socket, (f) => f.t === "pong");
    client.socket.emit("ping", { t: "ping", ts: 1764000000000 });
    const [frame] = await pong;
    expect(frame).toMatchObject({ t: "pong", ts: 1764000000000 });
    expect(frame!.serverTime).toEqual(expect.any(Number));
  });

  it("translates internal round events into v1 frames without disclosing an outcome early", async () => {
    const { bus, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const startsSeen: Frame[] = [];
    client.socket.on(AVIATOR_V1_FRAME_EVENT, (frame: Frame) => {
      if (frame.t === "round_start") startsSeen.push(frame);
    });
    const starts = waitForFrame(client.socket, (f) => f.t === "round_start");
    await emitEvent(bus, "round.waiting", {
      roundId: ROUND_ID, serverSeedHash: "abc123", startsAt: new Date(Date.now() + 1000).toISOString(), crashPoint: "9.99",
    });
    const [startFrame] = await starts;
    expect(startFrame).toMatchObject({ t: "round_start", roundId: ROUND_ID, seedHash: "abc123", state: "BETTING" });
    expect(startFrame).not.toHaveProperty("crashPoint");

    const closed = waitForFrame(client.socket, (f) => f.t === "betting_closed");
    await emitEvent(bus, "round.started", { roundId: ROUND_ID, startedAt: new Date(Date.now()).toISOString() });
    expect((await closed)[0]!.flightStart).toEqual(expect.any(Number));
    // Flight must not re-announce BETTING: exactly one round_start per round.
    expect(startsSeen).toHaveLength(1);
    expect(startsSeen[0]!.state).toBe("BETTING");

    const crash = waitForFrame(client.socket, (f) => f.t === "crash");
    await emitEvent(bus, "round.crashed", { roundId: ROUND_ID, crashPoint: "2.05" });
    const [crashFrame] = await crash;
    expect(crashFrame).toMatchObject({ t: "crash", roundId: ROUND_ID, mult: "2.05" });
    expect(crashFrame).not.toHaveProperty("seed");
  });

  it("acks cancel/auto/chat with reqId and broadcasts chat messages", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const acks = waitForFrame(client.socket, (f) => f.t === "ok", 4);
    const msg = waitForFrame(client.socket, (f) => f.t === "chat_msg");
    client.socket.emit("cancel_bet", { t: "cancel_bet", reqId: "ack-1", betId: BET_ID });
    client.socket.emit("auto_start", { t: "auto_start", reqId: "ack-2", panel: 1, amount: "10.00000000", rounds: 2, stopRules: {} });
    client.socket.emit("auto_stop", { t: "auto_stop", reqId: "ack-3", panel: 1 });
    client.socket.emit("chat", { t: "chat", reqId: "ack-4", text: "nice flight" });

    const frames = await acks;
    // cancel now waits for the Game service, so it no longer has the same
    // ordering as the synchronous acks; identity matters, emission order does not.
    expect(frames.map((f) => f.reqId).sort()).toEqual(["ack-1", "ack-2", "ack-3", "ack-4"]);
    expect(frames.map((f) => f.action).sort()).toEqual(["auto_start", "auto_stop", "cancel_bet", "chat"]);
    expect((await msg)[0]).toMatchObject({ t: "chat_msg", text: "nice flight" });
    expect(aviatorServerFrameSchema.safeParse(frames[3]).success).toBe(true);
    // cancel is an intent, not just an ack: it must use the same GameClient
    // cancel path as a canonical socket before reporting success.
    expect(game.calls.filter((c) => c.kind === "cancel")).toHaveLength(1);
    expect(game.calls.find((c) => c.kind === "cancel")?.input).toMatchObject({ betId: BET_ID });
  });

  it("throttles chat to the reference cadence without touching gameplay", async () => {
    const { game, port } = await setup();
    const client = await connectV1(port);
    sockets.push(client.socket);

    const first = waitForFrame(client.socket, (f) => f.t === "ok" && f.reqId === "chat-1");
    const refused = waitForFrame(client.socket, (f) => f.t === "error" && f.requestId === "chat-2");
    client.socket.emit("chat", { t: "chat", reqId: "chat-1", text: "first flight" });
    await first;
    client.socket.emit("chat", { t: "chat", reqId: "chat-2", text: "second flight" });

    expect((await refused)[0]).toMatchObject({ t: "error", requestId: "chat-2", code: "RATE_LIMITED", retryAfter: expect.any(Number) });
    expect(game.calls.filter((c) => c.kind === "place")).toHaveLength(0);
  });

  it("refuses muted players and configured blocked terms in v1 chat", async () => {
    const mutedEnv = realtimeEnvSchema.parse({ ...env, AVIATOR_CHAT_MUTED_USERS: "user-v1" });
    const muted = await setup(new V1Game(), new FakeEventBus(), allowAll, mutedEnv);
    const mutedClient = await connectV1(muted.port);
    sockets.push(mutedClient.socket);
    const mutedError = waitForFrame(mutedClient.socket, (f) => f.t === "error");
    mutedClient.socket.emit("chat", { t: "chat", reqId: "mute-1", text: "hello" });
    expect((await mutedError)[0]).toMatchObject({ code: "FORBIDDEN" });

    const filteredEnv = realtimeEnvSchema.parse({ ...env, AVIATOR_CHAT_BLOCKED_WORDS: "badword" });
    const filtered = await setup(new V1Game(), new FakeEventBus(), allowAll, filteredEnv);
    const filteredClient = await connectV1(filtered.port);
    sockets.push(filteredClient.socket);
    const filteredError = waitForFrame(filteredClient.socket, (f) => f.t === "error");
    filteredClient.socket.emit("chat", { t: "chat", reqId: "filter-1", text: "BadWord here" });
    expect((await filteredError)[0]).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("closes a silent v1 socket on the reference 45s budget", async () => {
    const shortEnv = realtimeEnvSchema.parse({
      ...env, HEARTBEAT_MS: 50, AVIATOR_V1_STALE_SOCKET_MS: 200, STALE_SOCKET_MS: 5000,
    });
    const { port } = await setup(new V1Game(), new FakeEventBus(), allowAll, shortEnv);
    const client = await connectV1(port);
    sockets.push(client.socket);
    const disconnected = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("silent v1 socket was not closed")), 2000);
      client.socket.on("disconnect", () => { clearTimeout(timer); resolve(); });
    });
    await disconnected;
  });

  it("enforces a per-v1-socket intent budget", async () => {
    const tinyEnv = realtimeEnvSchema.parse({
      ...env,
      SOCKET_MAX_EVENTS_PER_WINDOW: 2,
      SOCKET_EVENTS_WINDOW_MS: 60_000,
    });
    const { game, port } = await setup(new V1Game(), new FakeEventBus(), allowAll, tinyEnv);
    const client = await connectV1(port);
    sockets.push(client.socket);

    const errors = waitForFrame(client.socket, (f) => f.t === "error" && f.code === "RATE_LIMITED", 2);
    const acked = waitForFrame(client.socket, (f) => f.t === "ok" && f.action === "auto_stop", 2);
    // `auto_stop` has its own chat-independent cadence here, so this suite tests
    // the generic socket budget without colliding with the chat throttle.
    for (const reqId of ["b1", "b2", "b3", "b4"]) {
      client.socket.emit("auto_stop", { t: "auto_stop", reqId, panel: 1 });
    }
    await errors;
    await acked;
    await pause();

    // Only the first two intents reached the application; the rest were refused
    // on the socket before they could fan out.
    expect(client.frames.filter((f) => f.t === "ok" && f.action === "auto_stop")).toHaveLength(2);
    expect(game.calls).toHaveLength(0);
  });

  it("uses Aviator error codes and replays error responses too", async () => {
    // Handshake `read` is allowed; only the bet's `play` decision refuses.
    const denyBet: RgCheck = async ({ method }) => method === "POST"
      ? { allowed: false, code: "SELF_EXCLUDED", message: "account excluded" }
      : { allowed: true };
    const { game, port } = await setup(new V1Game(), new FakeEventBus(), denyBet);
    const client = await connectV1(port);
    sockets.push(client.socket);

    const errors = waitForFrame(client.socket, (f) => f.t === "bet_err", 2);
    const message = { t: "bet", reqId: "req-denied", panel: 1, amount: "10.00000000" };
    client.socket.emit("bet", message);
    client.socket.emit("bet", message);

    const [first, second] = await errors;
    expect(first).toMatchObject({ t: "bet_err", reqId: "req-denied", code: "PLAYER_BLOCKED" });
    expect((first!.details as { platformCode: string }).platformCode).toBe("ACCOUNT_SUSPENDED");
    expect(second).toEqual(first);
    expect(game.calls).toHaveLength(0);
  });

  it("never sends t-typed frames to canonical or legacy sockets", async () => {
    const { bus, port } = await setup();
    const canonical = await connectCanonical(port);
    sockets.push(canonical);
    const legacy = await new Promise<ClientSocket>((resolve, reject) => {
      const socket = ioClient(`http://127.0.0.1:${port}`, {
        query: { aviator: "1" }, transports: ["websocket"], reconnection: false, forceNew: true,
      });
      const timer = setTimeout(() => reject(new Error("legacy connect timeout")), 4000);
      socket.on("connect", () => { clearTimeout(timer); resolve(socket); });
      socket.on("connect_error", (e: Error) => { clearTimeout(timer); reject(e); });
    });
    sockets.push(legacy);

    const canonicalFrames: unknown[] = [];
    const legacyFrames: unknown[] = [];
    const canonicalProtocolFrames: unknown[] = [];
    const legacyProtocolFrames: unknown[] = [];
    // The additive envelope dialect deliberately carries `t` on the canonical
    // socket only. Exclude that one event here so this test keeps asserting what
    // it was written for: no v1-typed frame on any *other* canonical/legacy
    // event, and never on the v1 `frame` event itself.
    canonical.onAny((name: string, payload: unknown) => {
      if (name === PROTOCOL_EVENT) canonicalProtocolFrames.push(payload);
      else canonicalFrames.push(payload);
    });
    legacy.onAny((name: string, payload: unknown) => {
      if (name === PROTOCOL_EVENT) legacyProtocolFrames.push(payload);
      else legacyFrames.push(payload);
    });
    let typed = false;
    canonical.on(AVIATOR_V1_FRAME_EVENT, () => { typed = true; });
    legacy.on(AVIATOR_V1_FRAME_EVENT, () => { typed = true; });

    await emitEvent(bus, "round.waiting", { roundId: ROUND_ID, serverSeedHash: "abc", startsAt: new Date().toISOString() });
    bus.channelHandler!({ roundId: ROUND_ID, multiplier: "1.42", elapsedMs: 100 });
    await emitEvent(bus, "bet.placed", { betId: BET_ID, userId: "u-x", amount: "10.00000000", game: "crash" });
    await emitEvent(bus, "wallet.updated", { userId: "user-canonical", balance: "77.00000000" });
    await pause(100);

    expect(typed).toBe(false);
    for (const payload of [...canonicalFrames, ...legacyFrames]) {
      expect(payload).not.toHaveProperty("t");
    }
    // The new dialect reaches canonical sockets, but a legacy socket keeps its
    // original three-event contract byte for byte.
    expect(canonicalProtocolFrames.length).toBeGreaterThan(0);
    expect(legacyProtocolFrames).toHaveLength(0);
  });
});
