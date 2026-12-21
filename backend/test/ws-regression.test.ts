import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { createWebSocketServer } from "../src/ws.js";
import { serverSeedHash } from "../src/fairness.js";
import { DEFAULT_CONFIG, type GameConfig } from "../src/types.js";

/* Regression gates for WebSocket protocol defects: snapshot completeness,
   idempotency/ownership over the wire, room-scoped broadcasts, auto-bet
   lifecycle and disconnect cleanup, chat persistence/rate limiting, and
   malformed frame handling. */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

interface Waiter {
  predicate: (frame: any) => boolean;
  resolve: (frame: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  label: string;
}

class WsClient {
  readonly frames: any[] = [];
  readonly all: any[] = [];
  private waiters: Waiter[] = [];

  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => this.onFrame(JSON.parse(data.toString())));
  }

  static connect(url: string): Promise<WsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { handshakeTimeout: 3000 });
      const client = new WsClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", (err) => reject(err));
    });
  }

  private onFrame(frame: any) {
    this.all.push(frame);
    const index = this.waiters.findIndex((w) => w.predicate(frame));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    } else {
      this.frames.push(frame);
    }
  }

  send(frame: Record<string, unknown> | string) {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  waitFor(predicate: (frame: any) => boolean, timeoutMs = 4000, label = "frame"): Promise<any> {
    const index = this.frames.findIndex(predicate);
    if (index >= 0) {
      return Promise.resolve(this.frames.splice(index, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        predicate,
        resolve,
        reject,
        label,
        timer: setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(new Error(`timeout waiting for ${label}; queued=${JSON.stringify(this.frames)}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  clearQueued() {
    this.frames.length = 0;
  }

  async expectNo(predicate: (frame: any) => boolean, ms = 150, label = "unexpected frame"): Promise<void> {
    await sleep(ms);
    const found = this.frames.find(predicate);
    assert.equal(found, undefined, `${label}: ${JSON.stringify(found)}`);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }

  terminate() {
    try {
      this.ws.terminate();
    } catch {
      /* already closed */
    }
  }
}

interface WsHarness {
  db: CrashDatabase;
  wallet: WalletService;
  engine: GameEngine;
  config: GameConfig;
  context: ReturnType<typeof createWebSocketServer>;
  server: Server;
  url: string;
  connect: () => Promise<WsClient>;
  room: (roomId?: string, operatorId?: string) => any;
}

async function startWsHarness(
  t: TestContext,
  configOverrides: Partial<GameConfig> = {},
): Promise<WsHarness> {
  const saved = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  // Sandbox identity (no Firebase) and single configured tenant not required.
  setEnv("OPERATOR_ID", undefined);
  setEnv("FIREBASE_PROJECT_ID", undefined);
  setEnv("FIREBASE_AUTH_EMULATOR_HOST", undefined);
  setEnv("FIREBASE_REQUIRED", undefined);
  setEnv("ALLOWED_ORIGINS", undefined);
  setEnv("REALITY_CHECK_MS", undefined);

  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op_default", name: "Test operator", wallet_url: "internal://play" });
  for (const id of ["alice", "bob", "carol"]) {
    db.upsertPlayer({ id, operator_id: "op_default", currency: "INR", display_name: id });
  }
  const wallet = new WalletService(db, {
    "op_default:alice": "1000.00",
    "op_default:bob": "1000.00",
    "op_default:carol": "1000.00",
  });
  const config: GameConfig = {
    ...DEFAULT_CONFIG,
    bettingWindowMs: 400,
    pauseBetweenRoundsMs: 100_000,
    tickIntervalMs: 10,
    ...configOverrides,
  };
  const engine = new GameEngine(db, wallet, config);
  const server = createServer();
  const context = createWebSocketServer(server, engine, "/ws");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const clients: WsClient[] = [];

  t.after(async () => {
    engine.shutdown();
    for (const client of clients) client.terminate();
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  return {
    db,
    wallet,
    engine,
    config,
    context,
    server,
    url: `ws://127.0.0.1:${port}/ws`,
    connect: async () => {
      const client = await WsClient.connect(`ws://127.0.0.1:${port}/ws`);
      clients.push(client);
      return client;
    },
    room: (roomId = "room1", operatorId = "op_default") => (engine as any).getRoom(roomId, operatorId),
  };
}

async function authenticate(
  client: WsClient,
  playerId: string,
  overrides: Record<string, unknown> = {},
): Promise<any> {
  client.send({
    t: "auth",
    playerId,
    operatorId: "op_default",
    roomId: "room1",
    currency: "INR",
    ...overrides,
  });
  const snapshot = await client.waitFor((f) => f.t === "snapshot", 3000, `snapshot ${playerId}`);
  return snapshot;
}

test("WS play path: snapshot limits, idempotent bet/cash-out, ownership and crash reveal", async (t) => {
  const h = await startWsHarness(t, { bettingWindowMs: 500 });
  const round = h.engine.startRound("op_default", "room1");
  const r = h.room();
  r.crashPoint = "10.00";

  const alice = await h.connect();
  const snapshot = await authenticate(alice, "alice");
  assert.equal(snapshot.round.id, round.id);
  assert.equal(snapshot.round.state, "BETTING");
  assert.equal(snapshot.round.seedHash, round.seed_hash);
  assert.equal(snapshot.round.revealedSeed, null);
  assert.equal(snapshot.round.crashMult, null);
  assert.equal(snapshot.balance.amount, "1000.00");
  assert.equal(snapshot.balance.currency, "INR");
  assert.deepEqual(snapshot.limits, {
    minBet: "1.00",
    maxBet: "5000.00",
    maxWin: "100000.00",
    houseEdge: "0.01",
    crashMax: 10000,
    bettingWindowMs: 500,
  });
  assert.deepEqual(snapshot.myBets, []);
  assert.deepEqual(snapshot.history, []);
  assert.deepEqual(snapshot.chat, []);

  // Bet + duplicate reqId replay: one debit, same betId.
  alice.send({ t: "bet", reqId: "ws-bet-1", panel: 1, amount: "10.00" });
  const betOk = await alice.waitFor((f) => f.t === "bet_ok" && f.reqId === "ws-bet-1", 3000, "bet_ok");
  assert.equal(betOk.panel, 1);
  assert.equal(betOk.amount, "10.00");
  assert.equal(betOk.balance, "990.00");
  const balanceFrame = await alice.waitFor((f) => f.t === "balance", 3000, "balance");
  assert.equal(balanceFrame.amount, "990.00");
  assert.equal(balanceFrame.currency, "INR");

  alice.send({ t: "bet", reqId: "ws-bet-1", panel: 1, amount: "10.00" });
  const replay = await alice.waitFor((f) => f.t === "bet_ok" && f.reqId === "ws-bet-1", 3000, "bet replay");
  assert.equal(replay.betId, betOk.betId);
  assert.equal(replay.balance, "990.00");
  await alice.expectNo((f) => f.t === "balance", 120, "duplicate balance push");
  assert.equal(h.wallet.getBalance("op_default", "alice", "INR"), "990.00");

  // A different player in the same room cannot cash out or cancel Alice's bet.
  const bob = await h.connect();
  const bobSnapshot = await authenticate(bob, "bob");
  assert.equal(bobSnapshot.balance.amount, "1000.00");
  assert.deepEqual(bobSnapshot.myBets, []);

  bob.send({ t: "cashout", reqId: "steal-cash", betId: betOk.betId });
  const stolenCash = await bob.waitFor((f) => f.t === "cashout_err" && f.reqId === "steal-cash", 3000, "cashout_err");
  assert.equal(stolenCash.code, "FORBIDDEN");
  bob.send({ t: "cancel_bet", reqId: "steal-cancel", betId: betOk.betId });
  const stolenCancel = await bob.waitFor((f) => f.t === "bet_err" && f.reqId === "steal-cancel", 3000, "cancel err");
  assert.equal(stolenCancel.code, "FORBIDDEN");
  assert.equal(h.db.getBet(betOk.betId)?.status, "placed");

  // Wait for flight, make sure the seed is not leaked before the crash.
  await alice.waitFor((f) => f.t === "betting_closed", 3000, "betting_closed");
  const hiddenSeed = h.db.getRound(round.id)!.server_seed!;
  assert.equal(typeof hiddenSeed, "string");
  assert.ok(!JSON.stringify(alice.all).includes(hiddenSeed), "seed leaked before crash");
  assert.ok(!JSON.stringify(bob.all).includes(hiddenSeed), "seed leaked before crash");

  // Wait for a tick above 1.00x, then cash out.
  const tick = await alice.waitFor((f) => f.t === "tick" && Number(f.mult) > 1, 3000, "profitable tick");
  assert.ok(Number(tick.mult) > 1);
  alice.send({ t: "cashout", reqId: "cash-1", betId: betOk.betId });
  const cashout = await alice.waitFor((f) => f.t === "cashout_ok" && f.reqId === "cash-1", 3000, "cashout_ok");
  assert.equal(cashout.betId, betOk.betId);
  assert.equal(cashout.panel, 1);
  assert.equal(cashout.amount, "10.00");
  assert.ok(Number(cashout.mult) > 1);
  assert.equal(cashout.payout, (Number(cashout.mult) * 10).toFixed(2));
  assert.equal(cashout.balance, (990 + Number(cashout.payout)).toFixed(2));
  const cashBalance = await alice.waitFor(
    (f) => f.t === "balance" && f.amount === cashout.balance,
    3000,
    "cashout balance",
  );
  assert.equal(cashBalance.currency, "INR");

  // Replaying cash-out (new reqId) returns the same payout and balance.
  alice.send({ t: "cashout", reqId: "cash-2", betId: betOk.betId });
  const replayed = await alice.waitFor((f) => f.t === "cashout_ok" && f.reqId === "cash-2", 3000, "cashout replay");
  assert.equal(replayed.payout, cashout.payout);
  assert.equal(replayed.balance, cashout.balance);
  assert.equal(h.wallet.getBalance("op_default", "alice", "INR"), cashout.balance);

  // Force the crash and check the revealed seed + commitment.
  r.crashPoint = "1.03";
  const crash = await alice.waitFor((f) => f.t === "crash", 4000, "crash frame");
  assert.equal(crash.mult, "1.03");
  assert.equal(crash.seed, hiddenSeed);
  assert.equal(serverSeedHash(crash.seed), round.seed_hash);
  assert.equal(crash.clientSeed, round.client_seed);

  await waitFor(() => h.room().state === "WAITING", 3000, "round WAITING");
  const reconnect = await h.connect();
  const restored = await authenticate(reconnect, "alice");
  assert.equal(restored.round.id, round.id);
  assert.equal(restored.round.revealedSeed, hiddenSeed);
  assert.equal(restored.round.crashMult, "1.03");
  assert.deepEqual(restored.history, ["1.03"]);
  assert.equal(restored.myBets.length, 1);
  assert.equal(restored.myBets[0].betId, betOk.betId);
  assert.equal(restored.myBets[0].status, "won");
  assert.equal(restored.myBets[0].payout, cashout.payout);
  assert.equal(restored.balance.amount, cashout.balance);
});

test("WS room scoping: public feed stays in the room, private replies only reach their owner", async (t) => {
  const h = await startWsHarness(t, { bettingWindowMs: 2000 });
  const round1 = h.engine.startRound("op_default", "room1");
  const round2 = h.engine.startRound("op_default", "room2");
  h.room("room1").crashPoint = "10.00";
  h.room("room2").crashPoint = "10.00";

  const alice = await h.connect();
  await authenticate(alice, "alice", { roomId: "room1" });
  const bob = await h.connect();
  await authenticate(bob, "bob", { roomId: "room1" });
  const carol = await h.connect();
  const carolSnapshot = await authenticate(carol, "carol", { roomId: "room2" });
  assert.equal(carolSnapshot.round.id, round2.id);
  assert.notEqual(carolSnapshot.round.id, round1.id);

  alice.clearQueued();
  bob.clearQueued();
  carol.clearQueued();

  alice.send({ t: "bet", reqId: "room-bet", panel: 1, amount: "7.00" });
  const betOk = await alice.waitFor((f) => f.t === "bet_ok" && f.reqId === "room-bet", 3000, "bet_ok");
  const feed = await bob.waitFor((f) => f.t === "feed", 3000, "room feed");
  assert.equal(feed.list[0].type, "bet");
  assert.equal(feed.list[0].amount, "7.00");
  assert.equal(feed.list[0].username, "a***e");

  // Private bet_ok/balance are routed only to Alice; Bob only sees the feed.
  assert.ok(!bob.all.some((f) => f.t === "bet_ok"));
  assert.ok(!bob.all.some((f) => f.t === "balance"));
  await carol.expectNo((f) => f.t === "feed" || f.t === "bet_ok" || f.t === "balance", 200, "cross-room leak");
  assert.equal(carolSnapshot.myBets.length, 0);
  assert.equal(h.db.getBetsForRound(round2.id).length, 0);
  assert.equal(h.db.getBet(betOk.betId)?.round_id, round1.id);

  // Room chat is likewise scoped.
  bob.send({ t: "chat", reqId: "room-chat", text: "room one only" });
  const chatAlice = await alice.waitFor((f) => f.t === "chat_msg", 3000, "chat in room1");
  assert.equal(chatAlice.text, "room one only");
  await carol.expectNo((f) => f.t === "chat_msg", 200, "cross-room chat leak");
});

test("WS auto-bet start/stop, disconnect cleanup, chat relay/rate limit and ping", async (t) => {
  const h = await startWsHarness(t);
  h.engine.startRound("op_default", "room1");
  h.room().crashPoint = "10.00";

  const alice = await h.connect();
  await authenticate(alice, "alice");
  const bob = await h.connect();
  await authenticate(bob, "bob");

  // auto_start → ok + persisted active session; duplicate rejected.
  alice.send({
    t: "auto_start",
    reqId: "auto-1",
    panel: 1,
    amount: "5.00",
    rounds: 3,
    stopRules: { lossLimit: "20.00", _loss: "999.00" },
  });
  const started = await alice.waitFor((f) => f.t === "ok" && f.reqId === "auto-1", 3000, "auto_start ok");
  assert.equal(started.action, "auto_start");
  assert.equal(started.panel, 1);
  let sessions = h.db.getAutoSessionsForPlayer("op_default", "alice");
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].status, "active");
  const rules = JSON.parse(sessions[0].stop_rules);
  assert.equal(rules.lossLimit, "20.00");
  assert.equal(rules._loss, undefined);

  alice.send({ t: "auto_start", reqId: "auto-2", panel: 1, amount: "5.00", rounds: 3 });
  const duplicate = await alice.waitFor((f) => f.t === "error" && f.requestId === "auto-2", 3000, "duplicate auto");
  assert.equal(duplicate.code, "DUPLICATE_REQUEST");

  // auto_stop → ok + auto_stopped notification.
  alice.send({ t: "auto_stop", reqId: "auto-3", panel: 1 });
  const stoppedFrame = await alice.waitFor((f) => f.t === "auto_stopped", 3000, "auto_stopped frame");
  assert.equal(stoppedFrame.panel, 1);
  assert.equal(stoppedFrame.reason, "manual_stop");
  const stopOk = await alice.waitFor((f) => f.t === "ok" && f.reqId === "auto-3", 3000, "auto_stop ok");
  assert.equal(stopOk.action, "auto_stop");
  assert.equal(h.db.getAutoSessionsForPlayer("op_default", "alice")[0].status, "stopped");

  // A second panel session is stopped when the owning socket disconnects.
  const disconnectEvents: any[] = [];
  h.engine.on("auto:stopped", (frame: any) => disconnectEvents.push(frame));
  alice.send({ t: "auto_start", reqId: "auto-4", panel: 2, amount: "5.00", rounds: 2 });
  await alice.waitFor((f) => f.t === "ok" && f.reqId === "auto-4", 3000, "auto_start panel 2");
  assert.equal(h.db.getActiveAutoSessions().length, 1);
  await alice.close();
  await waitFor(
    () => h.db.getActiveAutoSessions().length === 0,
    3000,
    "auto session stopped on disconnect",
  );
  assert.ok(
    disconnectEvents.some((e: any) => e.panel === 2 && e.reason === "disconnected"),
    `expected disconnected stop, got ${JSON.stringify(disconnectEvents)}`,
  );

  // Reconnect Alice for chat tests.
  const alice2 = await h.connect();
  const snap = await authenticate(alice2, "alice");
  assert.equal(snap.balance.amount, "1000.00");

  // Chat sanitises control characters, broadcasts to the room and persists.
  alice2.send({ t: "chat", reqId: "chat-1", text: "  hi\u0000 there  " });
  const aChat = await alice2.waitFor((f) => f.t === "chat_msg" && f.text === "hi there", 3000, "alice chat");
  const bChat = await bob.waitFor((f) => f.t === "chat_msg" && f.text === "hi there", 3000, "bob chat");
  assert.equal(aChat.id, bChat.id);
  assert.equal(aChat.user, "a***e");
  assert.equal(typeof aChat.time, "number");
  assert.equal(h.db.getChatMessages("room1", 50, "op_default").length, 1);

  // Validation errors.
  alice2.send({ t: "chat", reqId: "chat-empty", text: "   \u0000 " });
  const empty = await alice2.waitFor((f) => f.t === "error" && f.requestId === "chat-empty", 3000, "empty chat");
  assert.equal(empty.code, "VALIDATION_FAILED");
  alice2.send({ t: "chat", reqId: "chat-long", text: "x".repeat(281) });
  const long = await alice2.waitFor((f) => f.t === "error" && f.requestId === "chat-long", 3000, "long chat");
  assert.equal(long.code, "VALIDATION_FAILED");

  // Chat rate limit: 5 messages per 10s window; 6th is refused and not stored.
  for (let i = 2; i <= 5; i++) {
    alice2.send({ t: "chat", reqId: `chat-${i}`, text: `message ${i}` });
    await alice2.waitFor((f) => f.t === "chat_msg" && f.text === `message ${i}`, 3000, `chat m${i}`);
  }
  alice2.send({ t: "chat", reqId: "chat-rl", text: "message 6" });
  const limited = await alice2.waitFor((f) => f.t === "error" && f.requestId === "chat-rl", 3000, "chat rate limit");
  assert.equal(limited.code, "RATE_LIMITED");
  assert.equal(h.db.getChatMessages("room1", 50, "op_default").length, 5);

  // Ping/pong echoes the client timestamp and server time.
  alice2.send({ t: "ping", ts: 12345 });
  const pong = await alice2.waitFor((f) => f.t === "pong", 3000, "pong");
  assert.equal(pong.ts, 12345);
  assert.ok(typeof pong.serverTime === "number" && pong.serverTime > 0);

  // A fresh reconnect restores persisted chat history.
  const carol = await h.connect();
  const carolSnap = await authenticate(carol, "carol");
  assert.equal(carolSnap.chat.length, 5);
  assert.equal(carolSnap.chat[0].text, "hi there");
  assert.equal(carolSnap.chat[0].user, "a***e");
  assert.equal(carolSnap.chat[4].text, "message 5");
});

test("WS rejects malformed and unauthenticated frames with structured errors", async (t) => {
  const h = await startWsHarness(t, { bettingWindowMs: 2000 });
  h.engine.startRound("op_default", "room1");

  const client = await h.connect();
  client.send("{not-json");
  const badJson = await client.waitFor((f) => f.t === "error", 3000, "bad json error");
  assert.equal(badJson.code, "VALIDATION_FAILED");
  assert.match(badJson.message, /Invalid JSON/i);

  client.send("[]");
  const badShape = await client.waitFor((f) => f.t === "error", 3000, "shape error");
  assert.equal(badShape.code, "VALIDATION_FAILED");

  client.send({ t: "bet", reqId: "unauth-bet", panel: 1, amount: "5.00" });
  const unauth = await client.waitFor((f) => f.t === "error" && f.requestId === "unauth-bet", 3000, "unauth error");
  assert.equal(unauth.code, "UNAUTHORIZED");

  await authenticate(client, "alice");

  client.send({ t: "bogus", reqId: "bogus-1" });
  const unknown = await client.waitFor((f) => f.t === "error" && f.requestId === "bogus-1", 3000, "unknown frame");
  assert.equal(unknown.code, "VALIDATION_FAILED");

  client.send({ t: "bet", reqId: "bad-panel", panel: 3, amount: "5.00" });
  const badPanel = await client.waitFor((f) => f.t === "bet_err" && f.reqId === "bad-panel", 3000, "bad panel");
  assert.equal(badPanel.code, "VALIDATION_FAILED");

  client.send({ t: "cashout", reqId: "no-bet" });
  const noBet = await client.waitFor((f) => f.t === "cashout_err" && f.reqId === "no-bet", 3000, "missing betId");
  assert.equal(noBet.code, "VALIDATION_FAILED");

  client.send({ t: "cancel_bet", reqId: "no-cancel-bet" });
  const noCancel = await client.waitFor((f) => f.t === "bet_err" && f.reqId === "no-cancel-bet", 3000, "missing cancel betId");
  assert.equal(noCancel.code, "VALIDATION_FAILED");

  client.send({ t: "auto_stop", reqId: "bad-auto-stop", panel: 9 });
  const badStop = await client.waitFor((f) => f.t === "error" && f.requestId === "bad-auto-stop", 3000, "bad auto_stop");
  assert.equal(badStop.code, "VALIDATION_FAILED");
});
