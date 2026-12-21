import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { createRestApi } from "../src/api.js";
import { createWebSocketServer } from "../src/ws.js";
import { GameEngine } from "../src/engine.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Security gates: admin auth + lockout, operator HMAC, rate limits,
   proxy trust, CORS, response headers, WebSocket origin and auth throttling. */

const ADMIN_KEY = "test-admin-key-0123456789";
const OPERATOR_SECRET = "test-operator-secret-0123456789";

interface ApiHarness {
  baseUrl: string;
  db: CrashDatabase;
  wallet: WalletService;
  close: () => Promise<void>;
}

async function startApi(env: Record<string, string> = {}): Promise<ApiHarness> {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  const restoreEnv = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op_default", name: "Test operator", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "player_1", operator_id: "op_default", currency: "INR", display_name: "player_1" });
  const wallet = new WalletService(db, { "op_default:player_1": "1000.00" });
  // The REST tests never drive the round engine; admin routes only call it on
  // block/self-exclusion, which these tests do not exercise.
  const engine = { stopAutoSessionsForPlayer() {} } as unknown as GameEngine;

  const app = createRestApi({ db, engine, wallet, config: DEFAULT_CONFIG });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    db,
    wallet,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      restoreEnv();
    },
  };
}

function signBody(body: string, opts: { timestamp?: number; secret?: string } = {}) {
  const timestamp = opts.timestamp ?? Date.now();
  const signature = createHmac("sha256", opts.secret ?? OPERATOR_SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return {
    "content-type": "application/json",
    "x-timestamp": String(timestamp),
    "x-signature": signature,
  };
}

function wsConnect(url: string, origin: string): Promise<WebSocket | { status: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin, handshakeTimeout: 3000 });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    ws.once("error", reject);
  });
}

function nextFrame(ws: WebSocket): Promise<any> {
  return new Promise((resolve) => {
    ws.once("message", (data) => resolve(JSON.parse(data.toString())));
  });
}

async function waitForFrame(ws: WebSocket, predicate: (frame: any) => boolean): Promise<any> {
  for (;;) {
    const frame = await nextFrame(ws);
    if (predicate(frame)) return frame;
  }
}

test("admin endpoints require the admin key", async () => {
  const api = await startApi({ ADMIN_API_KEY: ADMIN_KEY, RATE_LIMIT_ADMIN_MAX: "1000" });
  try {
    const anonymous = await fetch(`${api.baseUrl}/v1/admin/reports`);
    assert.equal(anonymous.status, 401);

    const wrong = await fetch(`${api.baseUrl}/v1/admin/reports`, {
      headers: { "x-admin-key": "definitely-wrong" },
    });
    assert.equal(wrong.status, 401);

    const ok = await fetch(`${api.baseUrl}/v1/admin/reports`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(ok.status, 200);
  } finally {
    await api.close();
  }
});

test("admin lockout throttles wrong keys but never locks out the real key", async () => {
  const api = await startApi({
    ADMIN_API_KEY: ADMIN_KEY,
    ADMIN_LOCKOUT_MAX_FAILURES: "3",
    ADMIN_LOCKOUT_BLOCK_MS: "60000",
    RATE_LIMIT_ADMIN_MAX: "1000",
  });
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${api.baseUrl}/v1/admin/reports`, {
        headers: { "x-admin-key": `wrong-${i}` },
      });
      assert.equal(res.status, 401);
    }
    // Guessing is now throttled...
    const lockedWrong = await fetch(`${api.baseUrl}/v1/admin/reports`, {
      headers: { "x-admin-key": "still-wrong" },
    });
    assert.equal(lockedWrong.status, 429);
    assert.ok(Number(lockedWrong.headers.get("retry-after")) > 0);
    // ...but the real administrator is never locked out by someone else's
    // failures on the same IP.
    const real = await fetch(`${api.baseUrl}/v1/admin/reports`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(real.status, 200);
  } finally {
    await api.close();
  }
});

test("operator wallet rejects missing, tampered and stale signatures", async () => {
  const api = await startApi({ OPERATOR_WEBHOOK_SECRET: OPERATOR_SECRET });
  const url = `${api.baseUrl}/v1/operator/wallet/balance`;
  const body = JSON.stringify({ playerId: "player_1", currency: "INR" });
  try {
    const unsigned = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    assert.equal(unsigned.status, 401);

    const tampered = await fetch(url, {
      method: "POST",
      headers: signBody(body),
      body: JSON.stringify({ playerId: "player_1", currency: "USD" }),
    });
    assert.equal(tampered.status, 401);

    const stale = await fetch(url, {
      method: "POST",
      headers: signBody(body, { timestamp: Date.now() - 6 * 60_000 }),
      body,
    });
    assert.equal(stale.status, 401);

    const signed = await fetch(url, { method: "POST", headers: signBody(body), body });
    assert.equal(signed.status, 200);
    const payload = (await signed.json()) as any;
    assert.equal(payload.status, "OK");
    assert.equal(payload.balance, "1000.00");
  } finally {
    await api.close();
  }
});

test("REST rate limiting returns 429 with Retry-After", async () => {
  const api = await startApi({ RATE_LIMIT_API_MAX: "3" });
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${api.baseUrl}/v1/rules`);
      assert.equal(res.status, 200);
    }
    const limited = await fetch(`${api.baseUrl}/v1/rules`);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    const payload = (await limited.json()) as any;
    assert.equal(payload.error.code, "RATE_LIMITED");
  } finally {
    await api.close();
  }
});

test("X-Forwarded-For is ignored unless TRUST_PROXY is set", async () => {
  let api = await startApi({ RATE_LIMIT_API_MAX: "2" });
  try {
    const call = (forwardedFor: string) =>
      fetch(`${api.baseUrl}/v1/rules`, { headers: { "x-forwarded-for": forwardedFor } });
    assert.equal((await call("1.1.1.1")).status, 200);
    assert.equal((await call("2.2.2.2")).status, 200);
    // Spoofing a new address must not buy a new bucket without TRUST_PROXY.
    assert.equal((await call("3.3.3.3")).status, 429);
  } finally {
    await api.close();
  }

  api = await startApi({ RATE_LIMIT_API_MAX: "2", TRUST_PROXY: "1" });
  try {
    const call = (forwardedFor: string) =>
      fetch(`${api.baseUrl}/v1/rules`, { headers: { "x-forwarded-for": forwardedFor } });
    assert.equal((await call("1.1.1.1")).status, 200);
    assert.equal((await call("1.1.1.1")).status, 200);
    assert.equal((await call("1.1.1.1")).status, 429);
    // With one trusted proxy hop, each forwarded client gets its own bucket.
    assert.equal((await call("2.2.2.2")).status, 200);
  } finally {
    await api.close();
  }
});

test("CORS only admits allowlisted origins", async () => {
  const api = await startApi({ ALLOWED_ORIGINS: "https://allowed.example" });
  const verifyBody = JSON.stringify({ serverSeed: "server-seed", clientSeed: "client-seed", nonce: 1 });
  try {
    const allowedGet = await fetch(`${api.baseUrl}/v1/rules`, {
      headers: { origin: "https://allowed.example" },
    });
    assert.equal(allowedGet.headers.get("access-control-allow-origin"), "https://allowed.example");

    const evilGet = await fetch(`${api.baseUrl}/v1/rules`, {
      headers: { origin: "https://evil.example" },
    });
    assert.equal(evilGet.status, 200);
    assert.equal(evilGet.headers.get("access-control-allow-origin"), null);

    const evilPost = await fetch(`${api.baseUrl}/v1/fairness/verify`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: verifyBody,
    });
    assert.equal(evilPost.status, 403);

    const allowedPost = await fetch(`${api.baseUrl}/v1/fairness/verify`, {
      method: "POST",
      headers: { origin: "https://allowed.example", "content-type": "application/json" },
      body: verifyBody,
    });
    assert.equal(allowedPost.status, 200);

    const preflight = await fetch(`${api.baseUrl}/v1/fairness/verify`, {
      method: "OPTIONS",
      headers: {
        origin: "https://allowed.example",
        "access-control-request-method": "POST",
      },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /X-Admin-Key/);

    const evilPreflight = await fetch(`${api.baseUrl}/v1/fairness/verify`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    assert.equal(evilPreflight.status, 403);
  } finally {
    await api.close();
  }
});

test("API responses carry defensive headers", async () => {
  const api = await startApi();
  try {
    const res = await fetch(`${api.baseUrl}/v1/rules`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    // Plain HTTP in this test: no HSTS.
    assert.equal(res.headers.get("strict-transport-security"), null);
  } finally {
    await api.close();
  }
});

test("REST operatorId query overrides are refused outside sandbox mode", async () => {
  const api = await startApi();
  try {
    const own = await fetch(`${api.baseUrl}/v1/rounds?operatorId=op_default`);
    assert.equal(own.status, 200);

    const foreign = await fetch(`${api.baseUrl}/v1/rounds?operatorId=other_operator`);
    assert.equal(foreign.status, 403);
  } finally {
    await api.close();
  }
});

test("a session cannot bet into another operator's or room's round", (t) => {
  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op1", name: "Op 1", wallet_url: "internal://play" });
  db.upsertOperator({ id: "op2", name: "Op 2", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "p1", operator_id: "op1", currency: "INR", display_name: "p1" });
  db.upsertPlayer({ id: "p2", operator_id: "op2", currency: "INR", display_name: "p2" });
  const wallet = new WalletService(db, { "op1:p1": "1000.00", "op2:p2": "1000.00" });
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  const round = engine.startRound("op1", "room1");
  t.after(() => {
    engine.shutdown();
    db.close();
  });

  const base = {
    roundId: round.id,
    playerId: "p2",
    operatorId: "op2",
    panel: 1 as const,
    reqId: "cross-op-1",
    stake: "10.00",
    currency: "INR",
  };
  assert.throws(
    () => engine.placeBet(base),
    (err: any) => err?.error?.code === "FORBIDDEN",
  );
  assert.throws(
    () => engine.placeBet({ ...base, playerId: "p1", operatorId: "op1", roomId: "room2", reqId: "cross-room-1" }),
    (err: any) => err?.error?.code === "FORBIDDEN",
  );
  // The owning session can still bet normally.
  const ok = engine.placeBet({ ...base, playerId: "p1", operatorId: "op1", roomId: "room1", reqId: "own-1" });
  assert.ok(ok.betId);
});

test("WebSocket connections enforce the origin allowlist", async (t) => {
  const server = createServer();
  const engine = { on() {} } as unknown as GameEngine;
  const context = createWebSocketServer(server, engine, "/ws");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const rejected = await wsConnect(`ws://127.0.0.1:${port}/ws`, "https://evil.example");
  assert.deepEqual(rejected, { status: 403 });

  const accepted = await wsConnect(`ws://127.0.0.1:${port}/ws`, `http://127.0.0.1:${port}`);
  assert.ok(accepted instanceof WebSocket);
  accepted.close();
});

test("demo sessions get a playable round and can bet", async (t) => {
  const db = new CrashDatabase(":memory:");
  const wallet = new WalletService(db, {});
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  const server = createServer();
  const context = createWebSocketServer(server, engine, "/ws");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    engine.shutdown();
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  const connected = await wsConnect(`ws://127.0.0.1:${port}/ws`, `http://127.0.0.1:${port}`);
  assert.ok(connected instanceof WebSocket);
  const ws = connected as WebSocket;

  const snapshotFrame = nextFrame(ws);
  ws.send(JSON.stringify({ t: "auth", mode: "demo", playerId: "demo_player", currency: "INR" }));
  const snapshot = await snapshotFrame;
  assert.equal(snapshot.t, "snapshot");
  assert.equal(snapshot.round.state, "BETTING");
  assert.ok(snapshot.round.id);

  const betFrame = waitForFrame(ws, (frame) => frame.t === "bet_ok");
  ws.send(JSON.stringify({ t: "bet", panel: 1, amount: "10.00", reqId: "demo-req-1" }));
  const betOk = await betFrame;
  assert.equal(betOk.amount, "10.00");
  ws.close();
});

test("unauthenticated sockets are closed after the auth timeout", async (t) => {
  process.env.WS_AUTH_TIMEOUT_MS = "150";
  const server = createServer();
  const engine = { on() {} } as unknown as GameEngine;
  const context = createWebSocketServer(server, engine, "/ws");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    delete process.env.WS_AUTH_TIMEOUT_MS;
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const connected = await wsConnect(`ws://127.0.0.1:${port}/ws`, `http://127.0.0.1:${port}`);
  assert.ok(connected instanceof WebSocket);
  const code = await new Promise<number>((resolve) => {
    (connected as WebSocket).on("close", (closeCode) => resolve(closeCode));
  });
  assert.equal(code, 4008);
});

test("WebSocket auth failures are throttled per IP", async (t) => {
  process.env.WS_AUTH_MAX_FAILURES = "2";
  const server = createServer();
  const engine = { on() {} } as unknown as GameEngine;
  const context = createWebSocketServer(server, engine, "/ws");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    delete process.env.WS_AUTH_MAX_FAILURES;
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const connected = await wsConnect(`ws://127.0.0.1:${port}/ws`, `http://127.0.0.1:${port}`);
  assert.ok(connected instanceof WebSocket);
  const ws = connected as WebSocket;

  // Two invalid auth frames exhaust the lockout budget...
  for (let i = 0; i < 2; i++) {
    const frame = nextFrame(ws);
    ws.send(JSON.stringify({ t: "auth", playerId: "p", operatorId: "o", currency: "!!" }));
    const reply = await frame;
    assert.equal(reply.t, "error");
    assert.notEqual(reply.code, "RATE_LIMITED");
  }
  // ...so the next attempt is refused before it is even validated.
  const frame = nextFrame(ws);
  ws.send(JSON.stringify({ t: "auth", playerId: "p", operatorId: "o", currency: "INR" }));
  const reply = await frame;
  assert.equal(reply.t, "error");
  assert.equal(reply.code, "RATE_LIMITED");
  ws.close();
});
