import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { NotificationService } from "../src/notifications.js";
import { createRestApi } from "../src/api.js";
import { createWebSocketServer } from "../src/ws.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Notification gates: persistence and unread accounting, per-player
   isolation, engine event hooks, operator alert webhooks, graceful behavior
   without push credentials, and the REST/WS delivery surfaces. */

const ADMIN_KEY = "notify-admin-key-0123456789";

test("notifications persist, emit one frame and track unread state", (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const service = new NotificationService(db);
  const frames: any[] = [];
  service.on("player", (n) => frames.push(n));

  const first = service.notifyPlayer({
    operatorId: "op1",
    playerId: "p1",
    type: "win",
    title: "Cashed out at 2.00x",
    body: "+200.00 INR",
    data: { betId: "b1" },
  });
  service.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "limits", title: "Limits", body: "Updated" });

  assert.equal(frames.length, 2);
  assert.equal(frames[0].frame.t, "notification");
  assert.equal(frames[0].frame.title, "Cashed out at 2.00x");
  assert.deepEqual(frames[0].frame.data, { betId: "b1" });

  assert.equal(service.unreadForPlayer("op1", "p1"), 2);
  const listed = service.listForPlayer("op1", "p1");
  assert.equal(listed.length, 2);
  assert.equal(listed.find((n) => n.id === first.id)?.kind, "win");

  // Partial and full read marking.
  assert.equal(service.markRead("op1", "p1", [first.id]), 1);
  assert.equal(service.unreadForPlayer("op1", "p1"), 1);
  assert.equal(service.markRead("op1", "p1"), 1);
  assert.equal(service.unreadForPlayer("op1", "p1"), 0);
});

test("notifications are isolated per player and operator", (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const service = new NotificationService(db);
  service.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "win", title: "A", body: "a" });
  service.notifyPlayer({ operatorId: "op1", playerId: "p2", type: "win", title: "B", body: "b" });

  assert.equal(service.listForPlayer("op1", "p1").length, 1);
  assert.equal(service.listForPlayer("op1", "p2").length, 1);
  assert.equal(service.listForPlayer("op2", "p1").length, 0);
  assert.equal(service.markRead("op1", "p2"), 1);
  assert.equal(service.unreadForPlayer("op1", "p1"), 1);
});

test("engine frames become player notifications and big-win alerts", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  db.upsertOperator({ id: "op1", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "p1", operator_id: "op1", currency: "INR", display_name: "p1" });
  const service = new NotificationService(db, { bigWinThreshold: "100" });

  service.handleEngineFrame("cashout:accepted", {
    t: "cashout_ok",
    betId: "b1",
    mult: "2.50",
    payout: "250.00",
    balance: "1250.00",
    amount: "100.00",
    _operatorId: "op1",
    _playerId: "p1",
    _roomId: "room1",
  });
  const win = service.listForPlayer("op1", "p1").find((n) => n.kind === "win");
  assert.ok(win);
  assert.match(win.title, /2\.50x/);
  assert.match(win.body, /250\.00 INR/);

  // Payout above the threshold also raises an operator alert.
  const alerts = db.listAdminAlerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, "big_win");

  service.handleEngineFrame("auto:stopped", {
    t: "auto_stopped",
    panel: 2,
    reason: "loss_limit",
    _operatorId: "op1",
    _playerId: "p1",
    _roomId: "room1",
  });
  const auto = service.listForPlayer("op1", "p1").find((n) => n.kind === "auto_stopped");
  assert.ok(auto);
  assert.match(auto.body, /loss limit/);

  // Frames without routing metadata are ignored.
  service.handleEngineFrame("cashout:accepted", { t: "cashout_ok", payout: "1.00" });
  await service.flush();
});

test("operator alerts are persisted and webhooked with an HMAC signature", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  let captured: { url: string; init: any } | null = null;
  const service = new NotificationService(db, {
    alertWebhookUrl: "https://alerts.example/hook",
    alertWebhookSecret: "alert-secret",
    fetchImpl: async (url: any, init: any) => {
      captured = { url: String(url), init };
      return new Response("", { status: 200 });
    },
  });

  service.alertOperator("player_blocked", "Player p1 blocked", { playerId: "p1" }, "critical");
  await service.flush();

  const stored = db.listAdminAlerts();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].type, "player_blocked");
  assert.equal(stored[0].severity, "critical");

  assert.ok(captured);
  const { url, init } = captured!;
  assert.equal(url, "https://alerts.example/hook");
  const timestamp = init.headers["x-timestamp"];
  const expected = createHmac("sha256", "alert-secret")
    .update(`${timestamp}.${init.body}`)
    .digest("hex");
  assert.equal(init.headers["x-signature"], expected);
  assert.equal(JSON.parse(init.body).type, "player_blocked");
});

test("push delivery degrades gracefully without VAPID keys or Firebase", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const service = new NotificationService(db);
  assert.equal(service.vapidKey, null);
  db.upsertPushSubscription({
    id: "s1",
    operatorId: "op1" as any,
    playerId: "p1" as any,
    endpoint: "https://push.example/sub",
    p256dh: "key",
    auth: "auth",
  });
  db.upsertDeviceToken({ id: "d1", operatorId: "op1" as any, playerId: "p1" as any, token: "fcm-token" });
  service.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "win", title: "A", body: "b" });
  await service.flush(); // must resolve without throwing
  assert.equal(db.listPushSubscriptions("op1" as any, "p1" as any).length, 1);
});

test("web push delivers to subscriptions and prunes gone endpoints", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const sent: Array<{ sub: any; payload: any }> = [];
  const fakeWebPush = {
    setVapidDetails() {},
    async sendNotification(sub: any, payload: string) {
      if (sub.endpoint.includes("gone")) {
        const err: any = new Error("subscription gone");
        err.statusCode = 410;
        throw err;
      }
      sent.push({ sub, payload: JSON.parse(payload) });
    },
  };
  const service = new NotificationService(db, {
    vapidPublicKey: "public-key",
    vapidPrivateKey: "private-key",
    webpushFactory: async () => fakeWebPush,
  });
  assert.equal(service.vapidKey, "public-key");

  db.upsertPushSubscription({
    id: "s1",
    operatorId: "op1" as any,
    playerId: "p1" as any,
    endpoint: "https://push.example/ok",
    p256dh: "k",
    auth: "a",
  });
  db.upsertPushSubscription({
    id: "s2",
    operatorId: "op1" as any,
    playerId: "p1" as any,
    endpoint: "https://push.example/gone",
    p256dh: "k",
    auth: "a",
  });

  service.notifyPlayer({
    operatorId: "op1",
    playerId: "p1",
    type: "limits",
    title: "Limits updated",
    body: "max stake 10.00",
    data: { maxStake: "10.00" },
  });
  await service.flush();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].sub.endpoint, "https://push.example/ok");
  assert.equal(sent[0].payload.title, "Limits updated");
  assert.equal(sent[0].payload.type, "limits");
  assert.deepEqual(sent[0].payload.data, { maxStake: "10.00" });

  // The 410 endpoint was pruned, the live one kept.
  const remaining = db.listPushSubscriptions("op1" as any, "p1" as any);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].endpoint, "https://push.example/ok");
});

test("push subscriptions and device tokens upsert by endpoint/token", (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());

  db.upsertPushSubscription({
    id: "a",
    operatorId: "op1" as any,
    playerId: "p1" as any,
    endpoint: "https://push.example/e",
    p256dh: "k1",
    auth: "a1",
  });
  db.upsertPushSubscription({
    id: "b",
    operatorId: "op2" as any,
    playerId: "p2" as any,
    endpoint: "https://push.example/e",
    p256dh: "k2",
    auth: "a2",
  });
  const subs = db.db.prepare("SELECT * FROM push_subscriptions WHERE endpoint = ?").all("https://push.example/e") as any[];
  assert.equal(subs.length, 1);
  assert.equal(subs[0].operator_id, "op2");
  assert.equal(subs[0].p256dh, "k2");

  db.upsertDeviceToken({ id: "d1", operatorId: "op1" as any, playerId: "p1" as any, token: "tok" });
  db.upsertDeviceToken({ id: "d2", operatorId: "op2" as any, playerId: "p2" as any, token: "tok" });
  const tokens = db.db.prepare("SELECT * FROM device_tokens WHERE token = ?").all("tok") as any[];
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].operator_id, "op2");

  assert.equal(db.deletePushSubscription("https://push.example/e"), true);
  assert.equal(db.deletePushSubscription("https://push.example/e"), false);
  assert.equal(db.deleteDeviceToken("tok"), true);
});

test("large notification data sets stay ordered, isolated and intact", (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const service = new NotificationService(db);

  const nastyTitle = "O'Reilly; DROP TABLE notifications; -- 🚀";
  const longBody = "x".repeat(2000);
  const trickyData = { nested: { a: 1 }, list: [1, 2, 3], str: 'quote"back\\slash', flag: true };
  service.notifyPlayer({
    operatorId: "op1",
    playerId: "p1",
    type: "edge",
    title: nastyTitle,
    body: longBody,
    data: trickyData,
  });
  for (let i = 0; i < 5000; i++) {
    service.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "bulk", title: `n${i}`, body: "b" });
  }
  service.notifyPlayer({ operatorId: "op1", playerId: "p2", type: "edge", title: "other", body: "b" });

  assert.equal(service.unreadForPlayer("op1", "p1"), 5001);
  // Newest first, and the requested limit is respected.
  assert.equal(service.listForPlayer("op1", "p1", 1)[0].title, "n4999");
  assert.equal(service.listForPlayer("op1", "p1", 100).length, 100);
  assert.equal(service.listForPlayer("op1", "p2").length, 1);

  // Content survives exactly (SQL-ish text, emoji, long body, JSON data).
  const stored = db
    .listNotifications("op1" as any, "p1" as any, 10_000)
    .find((row: any) => row.title === nastyTitle);
  assert.ok(stored);
  assert.equal(stored.body, longBody);
  assert.deepEqual(JSON.parse(stored.data), trickyData);

  // Read marking can never cross players, even with a foreign id.
  const foreign = db.listNotifications("op1" as any, "p2" as any)[0];
  assert.equal(service.markRead("op1", "p1", [foreign.id]), 0);
  assert.equal(service.markRead("op1", "p2", [foreign.id]), 1);
  assert.equal(service.unreadForPlayer("op1", "p1"), 5001);

  // The whole database is still consistent after the volume.
  const integrity = db.db.pragma("integrity_check") as any[];
  assert.equal(integrity[0].integrity_check, "ok");
  assert.equal((db.db.pragma("foreign_key_check") as any[]).length, 0);
});

async function startApiWithNotifier(
  t: { after: (fn: () => unknown) => void },
  env: Record<string, string> = {},
) {
  const saved: Record<string, string | undefined> = {};
  const setEnv = (key: string, value: string) => {
    if (!(key in saved)) saved[key] = process.env[key];
    process.env[key] = value;
  };
  setEnv("ADMIN_API_KEY", ADMIN_KEY);
  for (const [key, value] of Object.entries(env)) setEnv(key, value);
  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op_default", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "player_1", operator_id: "op_default", currency: "INR", display_name: "p1" });
  const wallet = new WalletService(db, {});
  const notifier = new NotificationService(db);
  const app = createRestApi({ db, wallet, engine: {} as any, config: DEFAULT_CONFIG, notifier });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });
  return { baseUrl: `http://127.0.0.1:${port}`, db, notifier };
}

test("notification REST endpoints validate and register channels", async (t) => {
  const api = await startApiWithNotifier(t);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${api.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  const config = await (await fetch(`${api.baseUrl}/v1/push/config`)).json();
  assert.equal(config.data.vapidPublicKey, null);
  assert.equal(config.data.webPushEnabled, false);

  api.notifier.notifyPlayer({ operatorId: "op_default", playerId: "player_1", type: "win", title: "A", body: "b" });
  const list = await (await fetch(`${api.baseUrl}/v1/notifications?playerId=player_1`)).json();
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.unread, 1);

  assert.equal((await post("/v1/notifications/read", {})).status, 422);
  const read = await (await post("/v1/notifications/read", { playerId: "player_1" })).json();
  assert.equal(read.data.updated, 1);
  assert.equal(read.data.unread, 0);

  // Push subscription validation + registration.
  assert.equal((await post("/v1/push/subscribe", { playerId: "player_1", endpoint: "not-a-url" })).status, 422);
  const subscribe = await post("/v1/push/subscribe", {
    playerId: "player_1",
    endpoint: "https://push.example/sub-1",
    keys: { p256dh: "k", auth: "a" },
  });
  assert.equal(subscribe.status, 200);
  assert.equal(api.db.listPushSubscriptions("op_default" as any, "player_1" as any).length, 1);

  const device = await post("/v1/push/device", { playerId: "player_1", token: "fcm-token-1", platform: "android" });
  assert.equal(device.status, 200);
  assert.equal(api.db.listDeviceTokens("op_default" as any, "player_1" as any).length, 1);

  // Admin alerts are admin-only.
  assert.equal((await fetch(`${api.baseUrl}/v1/admin/alerts`)).status, 401);
  const alerts = await fetch(`${api.baseUrl}/v1/admin/alerts`, { headers: { "x-admin-key": ADMIN_KEY } });
  assert.equal(alerts.status, 200);

  // Malformed inputs stay 4xx.
  assert.equal((await fetch(`${api.baseUrl}/v1/notifications?playerId=player_1&limit=abc`)).status, 422);
  assert.equal(
    (await post("/v1/notifications/read", {
      playerId: "player_1",
      ids: Array.from({ length: 101 }, (_, i) => `id-${i}`),
    })).status,
    422,
  );
  assert.equal(
    (await post("/v1/push/subscribe", {
      playerId: "player_1",
      endpoint: "https://push.example/sub-2",
      keys: { p256dh: "", auth: "a" },
    })).status,
    422,
  );
});

test("notification endpoints are rate limited", async (t) => {
  const api = await startApiWithNotifier(t, { RATE_LIMIT_NOTIFY_MAX: "2" });
  const post = (path: string, body: unknown) =>
    fetch(`${api.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  for (let i = 0; i < 2; i++) {
    assert.equal((await post("/v1/notifications/read", { playerId: "player_1" })).status, 200);
  }
  const limited = await post("/v1/notifications/read", { playerId: "player_1" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
});

test("in-app notifications are pushed to the player's socket", async (t) => {
  const db = new CrashDatabase(":memory:");
  const wallet = new WalletService(db, {});
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  engine.startRound("op_default", "room_default");
  const notifier = new NotificationService(db);
  const server = createServer();
  const context = createWebSocketServer(server, engine, "/ws", notifier);
  notifier.on("player", (n: any) => context.sendToPlayer(n.operatorId, n.playerId, n.frame));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    engine.shutdown();
    for (const client of context.wss.clients) client.terminate();
    context.wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    client.once("open", () => resolve(client));
    client.once("error", reject);
  });
  const next = (predicate: (frame: any) => boolean) =>
    new Promise<any>((resolve) => {
      const onMessage = (data: any) => {
        const frame = JSON.parse(data.toString());
        if (!predicate(frame)) return;
        ws.off("message", onMessage);
        resolve(frame);
      };
      ws.on("message", onMessage);
    });

  ws.send(
    JSON.stringify({
      t: "auth",
      playerId: "player_1",
      operatorId: "op_default",
      roomId: "room_default",
      currency: "INR",
    }),
  );
  await next((f) => f.t === "snapshot");

  const framePromise = next((f) => f.t === "notification");
  notifier.notifyPlayer({
    operatorId: "op_default",
    playerId: "player_1",
    type: "win",
    title: "Cashed out at 3.00x",
    body: "+300.00 INR",
  });
  const frame = await framePromise;
  assert.equal(frame.title, "Cashed out at 3.00x");
  assert.equal(frame.kind, "win");
  ws.close();
});
