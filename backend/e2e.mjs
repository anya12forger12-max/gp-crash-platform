// Deep end-to-end test for the Aviator crash backend.
// Boots the real server (dist/index.js) with fast round timings and drives it
// through WebSocket + REST: betting, cash-out, idempotency, cancel, loss,
// fairness verification, seed-leak checks, operator wallet HMAC, admin
// actions, malformed input, rate limiting, persistence and crash recovery.
//
// Requires Node >= 22 (global WebSocket/fetch) and a built backend:
//   npm run build && node e2e.mjs
// Override E2E_PORT / E2E_DB_PATH when the defaults clash.
import { spawn } from "node:child_process";
import { createHmac, createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const PORT = Number(process.env.E2E_PORT ?? 3979);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const DB_PATH = process.env.E2E_DB_PATH ?? join(tmpdir(), "aviator-e2e.db");
const ADMIN_KEY = "e2e-admin-key-0123456789";
const OP_SECRET = "e2e-operator-secret-0123456789";

let server = null;
let logChunks = [];

function startServer() {
  logChunks = [];
  server = spawn(process.execPath, ["dist/index.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      DB_PATH,
      NODE_ENV: "development",
      ADMIN_API_KEY: ADMIN_KEY,
      OPERATOR_WEBHOOK_SECRET: OP_SECRET,
      BETTING_WINDOW_MS: "900",
      PAUSE_BETWEEN_ROUNDS_MS: "300",
      TICK_INTERVAL_MS: "40",
      RATE_LIMIT_FAIRNESS_MAX: "5",
      // Keep rounds short in the harness (a 10000x cap can fly ~150s).
      CRASH_MAX: "10",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => logChunks.push(d));
  server.stderr.on("data", (d) => logChunks.push(d));
}

const serverLog = () => Buffer.concat(logChunks).toString("utf8");

async function waitHealthy(timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() - started > timeoutMs) throw new Error(`server did not become healthy:\n${serverLog()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function stopServer(signal = "SIGTERM") {
  if (!server) return;
  const child = server;
  server = null;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill(signal);
    setTimeout(resolve, 8000);
  });
}

/* ---------- WebSocket frame stream ---------- */
class FrameStream {
  constructor(ws) {
    this.queue = [];
    this.listeners = [];
    ws.addEventListener("message", (event) => {
      let frame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.queue.push(frame);
      for (const listener of [...this.listeners]) listener();
    });
  }

  drain(predicate) {
    this.queue = this.queue.filter((frame) => !predicate(frame));
  }

  next(predicate = () => true, timeoutMs = 10_000, label = "frame") {
    return new Promise((resolve, reject) => {
      const check = () => {
        const index = this.queue.findIndex(predicate);
        if (index < 0) return false;
        const [frame] = this.queue.splice(index, 1);
        cleanup();
        resolve(frame);
        return true;
      };
      const onMessage = () => check();
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `timeout waiting for ${label}; queued: ${this.queue.map((f) => f.t).slice(0, 20).join(",")}`,
          ),
        );
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        const index = this.listeners.indexOf(onMessage);
        if (index >= 0) this.listeners.splice(index, 1);
      };
      this.listeners.push(onMessage);
      check();
    });
  }
}

function openSocket() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => reject(new Error("ws open timeout")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`ws error: ${e?.message ?? e?.type ?? "unknown"}`));
    });
  });
}

const send = (ws, frame) => ws.send(JSON.stringify(frame));

/** Place a bet, using the given round when it is still open. */
async function placeBet(frames, ws, fields, hintRoundId = null, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let hint = hintRoundId;
  while (Date.now() < deadline) {
    let roundId = hint;
    hint = null;
    if (!roundId) {
      frames.drain((f) => f.t === "round_start");
      const start = await frames.next((f) => f.t === "round_start", timeoutMs, "round_start");
      roundId = start.roundId;
    }
    // Ignore rounds that are already over.
    if (frames.queue.some((f) => f.t === "crash" && f.roundId === roundId)) continue;
    send(ws, { t: "bet", roundId, ...fields });
    const reply = await frames.next(
      (f) => (f.t === "bet_ok" || f.t === "bet_err") && f.reqId === fields.reqId,
      5000,
      "bet reply",
    );
    if (reply.t === "bet_ok") return { roundId, betId: reply.betId, balance: reply.balance };
    if (reply.code !== "NOT_IN_BETTING_PHASE") return { error: reply };
  }
  throw new Error("could not place bet");
}

/* ---------- Signed operator requests ---------- */
function signedHeaders(body, { timestamp = Date.now(), secret = OP_SECRET } = {}) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return {
    "content-type": "application/json",
    "x-timestamp": String(timestamp),
    "x-signature": signature,
  };
}

async function operatorCall(action, payload, opts = {}) {
  const body = JSON.stringify(payload);
  const res = await fetch(`${BASE}/v1/operator/wallet/${action}`, {
    method: "POST",
    headers: signedHeaders(body, opts),
    body,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function operatorBalance(playerId = "player_1") {
  const { status, json } = await operatorCall("balance", { playerId, currency: "INR" });
  assert.equal(status, 200, `balance failed: ${JSON.stringify(json)}`);
  return json.balance;
}

async function admin(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "x-admin-key": ADMIN_KEY, ...(init.body ? { "content-type": "application/json" } : {}) },
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function main() {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${DB_PATH}${suffix}`, { force: true });
  const results = [];
  const pass = (name) => {
    results.push(name);
    console.log(`ok - ${name}`);
  };

  startServer();
  await waitHealthy();

  /* ---------- REST basics ---------- */
  assert.equal((await fetch(`${BASE}/healthz`)).status, 200);
  pass("health endpoint");

  const rules = await (await fetch(`${BASE}/v1/rules`)).json();
  assert.equal(rules.data.rtp, "0.99");
  pass("rules endpoint exposes 99% RTP");

  assert.equal((await fetch(`${BASE}/v1/admin/reports`)).status, 401);
  assert.equal((await fetch(`${BASE}/v1/admin/reports`, { headers: { "x-admin-key": "nope" } })).status, 401);
  pass("admin API rejects missing/wrong keys");

  /* ---------- WebSocket session ---------- */
  const ws = await openSocket();
  const frames = new FrameStream(ws);
  send(ws, { t: "auth", playerId: "player_1", operatorId: "op_default", roomId: "room_default", currency: "INR" });
  const snapshot = await frames.next((f) => f.t === "snapshot");
  assert.equal(snapshot.balance.amount, "5000.00");
  pass("WS auth returns snapshot with seeded balance");

  /* ---------- Bet + manual cash-out + idempotent replay ---------- */
  let win = null;
  let hintRound = snapshot.round?.state === "BETTING" ? snapshot.round.id : null;
  for (let attempt = 0; attempt < 6 && !win; attempt++) {
    const placed = await placeBet(frames, ws, { panel: 1, amount: "100.00", reqId: `e2e-bet-${attempt}` }, hintRound);
    hintRound = null;
    if (placed.error) continue;
    // Wait for this round to reach a cash-out-able multiplier, or crash.
    const trigger = await frames.next(
      (f) =>
        (f.t === "tick" && f.roundId === placed.roundId && Number(f.mult) >= 1.05) ||
        (f.t === "crash" && f.roundId === placed.roundId),
      120_000,
      "tick>=1.05 or crash",
    );
    if (trigger.t === "crash") continue; // lost this attempt, retry next round
    send(ws, { t: "cashout", betId: placed.betId, reqId: `e2e-co-${attempt}` });
    const reply = await frames.next(
      (f) => (f.t === "cashout_ok" || f.t === "cashout_err") && f.betId === placed.betId,
      10_000,
      "cashout reply",
    );
    if (reply.t === "cashout_ok") win = { reply, balanceAfterBet: placed.balance };
    // A crash between tick and cash-out marks the bet lost; retry.
  }
  assert.ok(win, "expected at least one successful cash-out");
  assert.equal(
    Number(win.reply.balance).toFixed(2),
    (Number(win.balanceAfterBet) + Number(win.reply.payout)).toFixed(2),
  );
  assert.equal(
    Number(win.reply.payout).toFixed(2),
    (Number(win.reply.amount) * Number(win.reply.mult)).toFixed(2),
  );
  pass(`bet + cash-out credits exactly stake x mult (${win.reply.mult}x)`);

  /* ---------- Notifications ---------- */
  {
    const winNotification = await frames.next(
      (f) => f.t === "notification" && f.kind === "win",
      10_000,
      "win notification",
    );
    assert.match(winNotification.title, /Cashed out/);
    pass("cash-out win is delivered as an in-app notification");

    const list = await (await fetch(`${BASE}/v1/notifications?playerId=player_1`)).json();
    assert.ok(list.data.items.some((n) => n.kind === "win"));
    assert.ok(list.data.unread >= 1);
    const read = await (
      await fetch(`${BASE}/v1/notifications/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ playerId: "player_1" }),
      })
    ).json();
    assert.ok(read.data.updated >= 1);
    assert.equal(read.data.unread, 0);
    pass("notification history and read state persist over REST");

    const pushConfig = await (await fetch(`${BASE}/v1/push/config`)).json();
    assert.equal(pushConfig.data.vapidPublicKey, null); // no VAPID keys in the harness
    const device = await fetch(`${BASE}/v1/push/device`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playerId: "player_1", token: "e2e-fcm-token", platform: "android" }),
    });
    assert.equal(device.status, 200);
    pass("push config and device registration endpoints respond");
  }

  // Replaying the cash-out must not credit twice.
  const balanceAfterWin = await operatorBalance();
  send(ws, { t: "cashout", betId: win.reply.betId, reqId: "e2e-double-co" });
  const replay = await frames.next((f) => f.t === "cashout_ok" && f.betId === win.reply.betId);
  assert.equal(replay.payout, win.reply.payout);
  assert.equal(await operatorBalance(), balanceAfterWin);
  pass("double cash-out is idempotent (no second credit)");

  /* ---------- Losing bet ---------- */
  {
    const placed = await placeBet(frames, ws, { panel: 1, amount: "50.00", reqId: "e2e-lose-1" });
    assert.ok(placed.betId, JSON.stringify(placed));
    await frames.next((f) => f.t === "crash" && f.roundId === placed.roundId, 120_000, "round crash");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await operatorBalance(), (Number(balanceAfterWin) - 50).toFixed(2));
    pass("uncashed bet loses exactly the stake");
  }

  /* ---------- Cancel bet refunds ---------- */
  {
    const before = await operatorBalance();
    const placed = await placeBet(frames, ws, { panel: 2, amount: "75.00", reqId: "e2e-cancel-1" });
    assert.ok(placed.betId, JSON.stringify(placed));
    send(ws, { t: "cancel_bet", betId: placed.betId, reqId: "e2e-cancel-2" });
    await frames.next((f) => f.t === "ok" && f.action === "cancel_bet");
    assert.equal(await operatorBalance(), before);
    pass("cancel_bet refunds the stake exactly");
  }

  /* ---------- Fairness verification + seed secrecy ---------- */
  {
    const placed = await placeBet(frames, ws, { panel: 1, amount: "10.00", reqId: "e2e-fair-1" });
    assert.ok(placed.betId, JSON.stringify(placed));
    // During the round the seed and crash point must not be exposed.
    const live = await (await fetch(`${BASE}/v1/rounds/${placed.roundId}`)).json();
    assert.equal(live.data.serverSeed, undefined);
    assert.equal(live.data.crashPoint, undefined);
    assert.ok(live.data.seedHash);
    pass("live round hides server seed and crash point");

    const crash = await frames.next((f) => f.t === "crash" && f.roundId === placed.roundId, 120_000, "crash");
    const verify = await (
      await fetch(`${BASE}/v1/fairness/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverSeed: crash.seed, clientSeed: crash.clientSeed, nonce: crash.nonce }),
      })
    ).json();
    assert.equal(verify.data.crashPoint, crash.mult);
    assert.equal(createHash("sha256").update(crash.seed).digest("hex"), verify.data.seedHash);
    pass("published crash point verifies from the revealed seed");

    const settled = await (await fetch(`${BASE}/v1/rounds/${placed.roundId}`)).json();
    assert.ok(settled.data.serverSeed);
    assert.equal(createHash("sha256").update(settled.data.serverSeed).digest("hex"), settled.data.seedHash);
    pass("round history reveals the committed seed after the crash");
  }

  /* ---------- Operator wallet HMAC ---------- */
  {
    const start = await operatorBalance();
    const debit = await operatorCall("debit", { txId: "e2e-debit-1", playerId: "player_1", amount: "50.00", currency: "INR" });
    assert.equal(debit.status, 200);
    assert.equal(debit.json.balance, (Number(start) - 50).toFixed(2));

    const replay = await operatorCall("debit", { txId: "e2e-debit-1", playerId: "player_1", amount: "50.00", currency: "INR" });
    assert.equal(replay.json.balance, debit.json.balance);
    assert.equal(await operatorBalance(), debit.json.balance);
    pass("operator debit applies once and replays idempotently");

    const rollback = await operatorCall("rollback", { txId: "e2e-rollback-1", originalTxId: "e2e-debit-1", reason: "e2e" });
    assert.equal(rollback.status, 200);
    assert.equal(rollback.json.balance, start);
    const second = await operatorCall("rollback", { txId: "e2e-rollback-2", originalTxId: "e2e-debit-1", reason: "e2e" });
    assert.equal(second.status, 200);
    assert.equal(await operatorBalance(), start);
    pass("rollback refunds once; a second rollback moves nothing");

    assert.equal((await operatorCall("balance", { playerId: "player_1", currency: "INR" }, { secret: "wrong" })).status, 401);
    assert.equal(
      (await operatorCall("balance", { playerId: "player_1", currency: "INR" }, { timestamp: Date.now() - 6 * 60_000 })).status,
      401,
    );
    pass("operator wallet rejects bad signatures and stale timestamps");
  }

  /* ---------- Admin actions take effect ---------- */
  {
    const blocked = await admin("/v1/admin/players/player_1/block", {
      method: "POST",
      body: JSON.stringify({ reason: "e2e", selfExclusion: false }),
    });
    assert.equal(blocked.status, 200);
    const blockedBet = await placeBet(frames, ws, { panel: 1, amount: "10.00", reqId: "e2e-blocked-1" });
    assert.equal(blockedBet.error?.code, "PLAYER_BLOCKED");
    pass("admin block is enforced in the bet path");

    const alerts = await admin("/v1/admin/alerts");
    assert.ok(alerts.json.data.items.some((a) => a.type === "player_blocked"));
    pass("player block raises an operator alert");

    await admin("/v1/admin/players/player_1/unblock", { method: "POST" });
    await admin("/v1/admin/players/player_1/limits", {
      method: "POST",
      body: JSON.stringify({ maxStake: "10.00" }),
    });
    const limitBet = await placeBet(frames, ws, { panel: 1, amount: "100.00", reqId: "e2e-limit-1" });
    assert.equal(limitBet.error?.code, "BET_LIMIT_EXCEEDED");
    await admin("/v1/admin/players/player_1/limits", { method: "POST", body: JSON.stringify({}) });
    pass("admin limits are enforced in the bet path");

    const reports = await admin("/v1/admin/reports");
    assert.equal(reports.status, 200);
    assert.ok(Number(reports.json.data.turnover) > 0);
    pass("admin report aggregates turnover");
  }

  /* ---------- Duplicate reqId never double-debits ---------- */
  {
    const placed = await placeBet(frames, ws, { panel: 1, amount: "20.00", reqId: "e2e-dup-req" });
    assert.ok(placed.betId);
    const balanceOnce = await operatorBalance();
    send(ws, { t: "bet", roundId: placed.roundId, panel: 2, amount: "20.00", reqId: "e2e-dup-req" });
    const replay = await frames.next((f) => f.t === "bet_ok" && f.reqId === "e2e-dup-req");
    assert.equal(replay.betId, placed.betId);
    assert.equal(await operatorBalance(), balanceOnce);
    send(ws, { t: "cancel_bet", betId: placed.betId, reqId: "e2e-dup-cancel" });
    await frames.next((f) => f.t === "ok" && f.action === "cancel_bet");
    pass("reusing a reqId returns the same bet without a second debit");
  }

  /* ---------- Malformed input cannot crash the server ---------- */
  {
    const junk = [
      "not json",
      "null",
      "[]",
      '{"t":"bet"}',
      '{"t":"bet","panel":"x","amount":{}}',
      '{"t":"unknown-frame"}',
      '{"t":"auth","operatorId":5}',
      '{"t":"chat","text":5}',
      '{"t":"cashout","betId":{"$ne":null}}',
    ];
    for (const frame of junk) ws.send(frame);
    // Deeply nested JSON in an echoed field.
    let deep = "1";
    for (let i = 0; i < 500; i++) deep = `{"a":${deep}}`;
    ws.send(`{"t":"ping","ts":${deep}}`);
    send(ws, { t: "ping", ts: 42 });
    const pong = await frames.next((f) => f.t === "pong" && f.ts === 42, 10_000, "pong after fuzz");
    assert.equal(pong.ts, 42);
    pass("malformed WS frames are rejected without crashing the socket");

    const restCases = [
      ["/v1/rounds?limit=abc", 422],
      ["/v1/rounds?cursor=%7B%7D", 422],
      ["/v1/nope", 404],
      ["/v1/me", 400],
      ["/v1/me?playerId=%00x", 400],
    ];
    for (const [path, expected] of restCases) {
      const res = await fetch(`${BASE}${path}`);
      assert.equal(res.status, expected, `${path} -> ${res.status}`);
    }
    const badJson = await fetch(`${BASE}/v1/fairness/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{oops",
    });
    assert.equal(badJson.status, 422);
    const huge = await fetch(`${BASE}/v1/fairness/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ serverSeed: "x".repeat(300_000) }),
    });
    assert.equal(huge.status, 413);
    pass("malformed REST input is rejected with 4xx, never 5xx");
  }

  /* ---------- Fairness endpoint rate limiting ---------- */
  {
    let last = null;
    for (let i = 0; i < 10; i++) {
      last = await fetch(`${BASE}/v1/fairness/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverSeed: `s-${i}`, clientSeed: "c", nonce: i }),
      });
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get("retry-after")) > 0);
    pass("fairness endpoint rate limits with Retry-After");
  }

  /* ---------- Persistence across restart ---------- */
  const balanceBeforeRestart = await operatorBalance();
  await stopServer("SIGTERM");
  startServer();
  await waitHealthy();
  assert.equal(await operatorBalance(), balanceBeforeRestart);
  pass("wallet balance survives a restart");

  /* ---------- Crash recovery refunds an open bet ---------- */
  {
    const ws2 = await openSocket();
    const frames2 = new FrameStream(ws2);
    send(ws2, { t: "auth", playerId: "player_1", operatorId: "op_default", roomId: "room_default", currency: "INR" });
    await frames2.next((f) => f.t === "snapshot");
    const before = await operatorBalance();
    const placed = await placeBet(frames2, ws2, { panel: 1, amount: "123.00", reqId: "e2e-recovery-1" });
    assert.ok(placed.betId, JSON.stringify(placed));
    assert.equal(await operatorBalance(), (Number(before) - 123).toFixed(2));
    // Kill during the betting window: nothing can settle in between, so the
    // restart recovery must refund the pending stake.
    ws2.close();
    await stopServer("SIGKILL");
    startServer();
    await waitHealthy();
    assert.equal(await operatorBalance(), before);
    pass("restart refunds a bet left open by a crash");
  }

  await stopServer("SIGTERM");
  console.log(`\n${results.length} end-to-end checks passed`);
}

main().catch(async (err) => {
  console.error("E2E FAILURE:", err);
  console.error("--- server log ---\n" + serverLog().split("\n").slice(-30).join("\n"));
  await stopServer("SIGKILL");
  process.exit(1);
});
