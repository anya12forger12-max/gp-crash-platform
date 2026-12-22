import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { createWebSocketServer } from "../src/ws.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Wire-level gates for the WebSocket server: payload cap, heartbeat,
   per-IP connection cap, frame validation before auth, and chat limiting. */

class Frames {
  queue: any[] = [];
  private listeners: Array<() => void> = [];

  constructor(ws: WebSocket) {
    ws.on("message", (data) => {
      let frame: any;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      this.queue.push(frame);
      for (const listener of [...this.listeners]) listener();
    });
  }

  next(predicate: (frame: any) => boolean = () => true, timeoutMs = 6000, label = "frame"): Promise<any> {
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
        reject(new Error(`timeout waiting for ${label}; queued: ${this.queue.map((f) => f.t).join(",")}`));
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

async function startWs(
  t: { after: (fn: () => unknown) => void },
  env: Record<string, string> = {},
) {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  const db = new CrashDatabase(":memory:");
  const wallet = new WalletService(db, {});
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  engine.startRound("op_default", "room_default");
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
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { url: `ws://127.0.0.1:${port}/ws`, port };
}

function connect(url: string): Promise<WebSocket | { status: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 3000 });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    ws.once("error", reject);
  });
}

const closedWith = (ws: WebSocket, timeoutMs = 8000) =>
  new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("socket did not close in time")), timeoutMs);
    ws.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

test("oversized frames close the socket", async (t) => {
  const { url } = await startWs(t);
  const ws = (await connect(url)) as WebSocket;
  const closed = closedWith(ws);
  ws.send("x".repeat(70 * 1024));
  assert.equal(await closed, 1009);
});

test("silent sockets are closed by the heartbeat", async (t) => {
  const { url } = await startWs(t, { WS_HEARTBEAT_TIMEOUT_MS: "300" });
  const ws = (await connect(url)) as WebSocket;
  assert.equal(await closedWith(ws), 4001);
});

test("per-IP connection cap is enforced", async (t) => {
  const { url } = await startWs(t, { WS_MAX_CONNECTIONS_PER_IP: "2" });
  const first = await connect(url);
  const second = await connect(url);
  assert.ok(first instanceof WebSocket);
  assert.ok(second instanceof WebSocket);
  const third = await connect(url);
  assert.deepEqual(third, { status: 429 });
  (first as WebSocket).terminate();
  (second as WebSocket).terminate();
});

test("frames are validated and auth is single-shot", async (t) => {
  const { url } = await startWs(t);
  const ws = (await connect(url)) as WebSocket;
  const frames = new Frames(ws);
  const raw = (text: string) => ws.send(text);

  raw("not json");
  assert.equal((await frames.next((f) => f.t === "error")).code, "VALIDATION_FAILED");

  raw("null");
  assert.equal((await frames.next((f) => f.t === "error")).code, "VALIDATION_FAILED");

  raw("[]");
  assert.equal((await frames.next((f) => f.t === "error")).code, "VALIDATION_FAILED");

  // No session yet: everything else is unauthorized.
  raw(JSON.stringify({ t: "bet", panel: 1, amount: "10.00", reqId: "r1" }));
  assert.equal((await frames.next((f) => f.t === "error")).code, "UNAUTHORIZED");

  // Invalid auth inputs are refused.
  raw(JSON.stringify({ t: "auth", playerId: "p", operatorId: "o", currency: "!!" }));
  assert.equal((await frames.next((f) => f.t === "error")).code, "VALIDATION_FAILED");

  raw(JSON.stringify({ t: "auth", playerId: "bad\u0000id", operatorId: "o", currency: "INR" }));
  assert.equal((await frames.next((f) => f.t === "error")).code, "UNAUTHORIZED");

  // Valid sandbox auth yields a snapshot...
  raw(JSON.stringify({ t: "auth", playerId: "protocol_player", operatorId: "op_default", currency: "INR" }));
  const snapshot = await frames.next((f) => f.t === "snapshot");
  assert.equal(snapshot.round.state, "BETTING");

  // ...and a second auth is refused.
  raw(JSON.stringify({ t: "auth", playerId: "protocol_player", operatorId: "op_default", currency: "INR" }));
  const second = await frames.next((f) => f.t === "error");
  assert.equal(second.code, "VALIDATION_FAILED");
  assert.match(second.message, /Already authenticated/);
  ws.close();
});

test("chat is rate limited per socket", async (t) => {
  const { url } = await startWs(t);
  const ws = (await connect(url)) as WebSocket;
  const frames = new Frames(ws);
  ws.send(JSON.stringify({ t: "auth", playerId: "chat_player", operatorId: "op_default", currency: "INR" }));
  await frames.next((f) => f.t === "snapshot");

  for (let i = 0; i < 5; i++) {
    ws.send(JSON.stringify({ t: "chat", text: `hello ${i}` }));
    const echoed = await frames.next((f) => f.t === "chat_msg");
    assert.equal(echoed.text, `hello ${i}`);
  }
  ws.send(JSON.stringify({ t: "chat", text: "one too many" }));
  const limited = await frames.next((f) => f.t === "error");
  assert.equal(limited.code, "RATE_LIMITED");
  ws.close();
});
