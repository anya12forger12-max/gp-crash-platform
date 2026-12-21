import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { NotificationService } from "../src/notifications.js";
import { createRestApi } from "../src/api.js";
import {
  ANDROID_CHANNEL_IDS,
  PUSH_CATEGORIES,
  PUSH_TEMPLATES,
  PushService,
  classifyFcmError,
  templateForNotification,
  type FcmPushMessage,
  type PushSender,
} from "../src/push.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Push notifications: fixed categories/templates, durable outbox with
   dedupe + retry backoff, invalid-token cleanup, preference-aware device
   lifecycle, admin-only sends and account deletion. */

const ADMIN_KEY = "push-test-admin-key-0123456789";

interface SentRecord {
  message: FcmPushMessage;
}

function makePush(
  db: CrashDatabase,
  opts: {
    send?: (message: FcmPushMessage) => Promise<string>;
    now?: () => number;
    random?: () => number;
    logs?: Array<{ level: string; message: string; fields: any }>;
    retryBaseMs?: number;
    retryMaxMs?: number;
    maxAttempts?: number;
  } = {},
) {
  const sent: SentRecord[] = [];
  const sender: PushSender = {
    async send(message) {
      if (opts.send) return opts.send(message);
      sent.push({ message });
      return `projects/test/messages/${sent.length}`;
    },
  };
  const logs = opts.logs ?? [];
  const logger = {
    warn: (message: string, fields: any) => logs.push({ level: "warn", message, fields }),
    error: (message: string, fields: any) => logs.push({ level: "error", message, fields }),
  };
  const push = new PushService(db, {
    sender,
    now: opts.now,
    random: opts.random,
    logger,
    retryBaseMs: opts.retryBaseMs ?? 30_000,
    retryMaxMs: opts.retryMaxMs ?? 3_600_000,
    maxAttempts: opts.maxAttempts ?? 6,
    intervalMs: 60_000,
    enabled: true,
  });
  return { push, sent, logs };
}

function registerDevice(
  db: CrashDatabase,
  overrides: Partial<{
    id: string;
    operatorId: string;
    playerId: string;
    token: string;
    appUpdates: boolean;
    accountSecurity: boolean;
    appVersion: string;
  }> = {},
) {
  db.upsertDeviceToken({
    id: overrides.id ?? "device-1",
    operatorId: (overrides.operatorId ?? "op1") as any,
    playerId: (overrides.playerId ?? "p1") as any,
    token: overrides.token ?? "fcm-token-secret-1",
    platform: "android",
    appUpdates: overrides.appUpdates,
    accountSecurity: overrides.accountSecurity,
    appVersion: overrides.appVersion,
  });
}

test("push exposes exactly two categories, fixed templates and channel ids", () => {
  assert.deepEqual([...PUSH_CATEGORIES], ["app_updates", "account_security"]);
  assert.deepEqual(Object.keys(ANDROID_CHANNEL_IDS).sort(), ["account_security", "app_updates"]);
  assert.equal(ANDROID_CHANNEL_IDS.app_updates, "app_updates");
  assert.equal(ANDROID_CHANNEL_IDS.account_security, "account_security");

  for (const template of Object.values(PUSH_TEMPLATES)) {
    assert.ok(template.title.length > 0 && template.title.length <= 80);
    assert.ok(template.body.length > 0 && template.body.length <= 160);
    assert.ok(template.category === "app_updates" || template.category === "account_security");
    assert.ok(template.route === "app_update" || template.route === "account_security");
    // Templates are fixed, PII-free strings: no placeholders or secrets.
    assert.doesNotMatch(`${template.title} ${template.body}`, /\$\{|\{|password|token|email|code/i);
  }

  // Existing in-app event types map only when they belong to the two categories.
  assert.equal(templateForNotification({ type: "win" }), null);
  assert.equal(templateForNotification({ type: "auto_stopped" }), null);
  assert.equal(templateForNotification({ type: "reality_check" }), null);
  assert.equal(templateForNotification({ type: "promo_offer" }), null);
  assert.equal(templateForNotification({ type: "limits" }), "security_limits_changed");
  assert.equal(
    templateForNotification({ type: "account_status", data: { status: "blocked" } }),
    "security_account_blocked",
  );
  assert.equal(
    templateForNotification({ type: "account_status", data: { status: "self_excluded" } }),
    "security_self_excluded",
  );
  assert.equal(
    templateForNotification({ type: "account_status", data: { status: "active" } }),
    "security_account_unblocked",
  );
  assert.equal(templateForNotification({ type: "app_updates" }), "app_update_available");
  assert.equal(
    templateForNotification({ type: "account_security", data: { template: "security_new_signin" } }),
    "security_new_signin",
  );
  // Cannot smuggle an app_updates template through account_security.
  assert.equal(
    templateForNotification({ type: "account_security", data: { template: "app_update_available" } }),
    null,
  );
});

test("enqueue respects per-category switches and deduplicates by event key", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const { push, sent } = makePush(db, { now: () => 1_000_000 });

  registerDevice(db, { id: "d1", token: "tok-all-on" });
  registerDevice(db, {
    id: "d2",
    token: "tok-no-updates",
    playerId: "p2",
    appUpdates: false,
  });
  registerDevice(db, {
    id: "d3",
    token: "tok-no-security",
    playerId: "p3",
    accountSecurity: false,
  });

  // App-update broadcast goes to every device that enabled app updates.
  const broadcast = push.enqueueTemplate({
    template: "app_update_available",
    eventKey: "app-update:1.2.3",
  });
  assert.equal(broadcast.category, "app_updates");
  assert.equal(broadcast.enqueued, 2);
  assert.equal(broadcast.skipped, 1);

  // Repeating the same event is fully deduplicated.
  const again = push.enqueueTemplate({
    template: "app_update_available",
    eventKey: "app-update:1.2.3",
  });
  assert.equal(again.enqueued, 0);
  assert.equal(again.skipped, 3);

  // Security alerts target one player and respect their switch.
  const security = push.enqueueTemplate({
    operatorId: "op1",
    playerId: "p1",
    template: "security_account_blocked",
    eventKey: "evt-1",
  });
  assert.equal(security.enqueued, 1);
  const optedOut = push.enqueueTemplate({
    operatorId: "op1",
    playerId: "p3",
    template: "security_account_blocked",
    eventKey: "evt-2",
  });
  assert.equal(optedOut.enqueued, 0);
  assert.equal(optedOut.skipped, 1);

  assert.equal(push.outboxCounts().pending, 3);
  await push.flush();
  assert.equal(sent.length, 3);
  assert.deepEqual(push.outboxCounts(), { sent: 3 });

  // The delivered message uses the fixed template, correct channel/tag and
  // contains no user-supplied title/body.
  const update = sent.find((s) => s.message.data.template === "app_update_available");
  assert.ok(update);
  assert.equal(update!.message.notification.title, PUSH_TEMPLATES.app_update_available.title);
  assert.equal(update!.message.notification.body, PUSH_TEMPLATES.app_update_available.body);
  assert.equal(update!.message.android.notification.channelId, "app_updates");
  assert.equal(update!.message.android.notification.tag, update!.message.data.notificationId);
  assert.equal(update!.message.data.category, "app_updates");
  assert.equal(update!.message.data.route, "app_update");

  const blocked = sent.find((s) => s.message.data.template === "security_account_blocked");
  assert.ok(blocked);
  assert.equal(blocked!.message.android.notification.channelId, "account_security");
  assert.equal(blocked!.message.android.notification.sound, "default");
  assert.equal(blocked!.message.data.route, "account_security");

  // Security alerts must identify a player.
  assert.throws(() =>
    push.enqueueTemplate({ template: "security_limits_changed", eventKey: "no-player" }),
  );
  // Unknown templates are rejected.
  assert.throws(() => push.enqueueTemplate({ template: "promo_come_back", eventKey: "x" }));
});

test("retryable failures back off with increasing delays up to max attempts", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  let clock = 1_000_000;
  const logs: Array<{ level: string; message: string; fields: any }> = [];
  let failuresLeft = 2;
  const { push } = makePush(db, {
    now: () => clock,
    random: () => 0.5, // no jitter
    retryBaseMs: 1_000,
    retryMaxMs: 8_000,
    maxAttempts: 4,
    logs,
    send: async () => {
      if (failuresLeft > 0) {
        failuresLeft--;
        const err: any = new Error("service unavailable");
        err.code = "messaging/server-unavailable";
        throw err;
      }
      return "ok";
    },
  });
  registerDevice(db, { token: "secret-token-retry" });
  push.enqueueTemplate({
    template: "security_account_unblocked",
    operatorId: "op1",
    playerId: "p1",
    eventKey: "evt-retry",
  });

  await push.flush();
  let row = db.listPushOutbox(1)[0];
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.equal(row.next_attempt_at - clock, 1_000);
  assert.equal(row.last_error_code, "messaging/server-unavailable");

  // Not due yet: flush does nothing.
  await push.flush();
  row = db.listPushOutbox(1)[0];
  assert.equal(row.attempts, 1);

  clock += 1_000;
  await push.flush();
  row = db.listPushOutbox(1)[0];
  assert.equal(row.attempts, 2);
  // Second delay is larger than the first.
  assert.equal(row.next_attempt_at - clock, 2_000);

  clock += 2_000;
  await push.flush();
  row = db.listPushOutbox(1)[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 2);
  assert.equal(row.last_error_code, null);

  // Logs never include the device token.
  const serialized = JSON.stringify(logs);
  assert.ok(logs.length >= 2);
  assert.ok(!serialized.includes("secret-token-retry"));
  for (const entry of logs) {
    assert.equal(entry.fields.token, undefined);
    assert.ok(entry.fields.outboxId);
    assert.ok(entry.fields.errorCode);
  }
});

test("permanent failure after max attempts and invalid tokens are handled", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  let clock = 5_000;
  const logs: Array<{ level: string; message: string; fields: any }> = [];
  let mode: "unavailable" | "invalid" = "unavailable";
  const { push } = makePush(db, {
    now: () => clock,
    random: () => 0.5,
    retryBaseMs: 1_000,
    retryMaxMs: 8_000,
    maxAttempts: 3,
    logs,
    send: async (message) => {
      if (mode === "unavailable") {
        const err: any = new Error("temporary");
        err.code = "messaging/internal-error";
        throw err;
      }
      const err: any = new Error(
        `Requested entity was not found for token ${message.token}`,
      );
      err.code = "messaging/registration-token-not-registered";
      throw err;
    },
  });

  registerDevice(db, { id: "d-max", token: "token-max-attempts" });
  push.enqueueTemplate({
    template: "security_limits_changed",
    operatorId: "op1",
    playerId: "p1",
    eventKey: "evt-max",
  });

  for (let i = 0; i < 3; i++) {
    await push.flush();
    clock += 60_000;
  }
  const dead = db.listPushOutbox(1)[0];
  assert.equal(dead.status, "dead");
  assert.equal(dead.attempts, 3);
  assert.equal(dead.last_error_code, "messaging/internal-error");

  // Invalid token: removed from device_tokens and pending rows cancelled.
  mode = "invalid";
  clock += 60_000;
  registerDevice(db, { id: "d-invalid", token: "token-invalid-secret" });
  push.enqueueTemplate({
    template: "security_new_signin",
    operatorId: "op1",
    playerId: "p1",
    eventKey: "evt-invalid",
  });
  await push.flush();

  assert.equal(db.getDeviceToken("token-invalid-secret"), undefined);
  assert.equal(db.listDeviceTokens("op1" as any, "p1" as any).length, 0);
  const latest = db
    .listPushOutbox(10)
    .find((r) => r.template === "security_new_signin");
  assert.equal(latest.status, "cancelled");

  // Neither the error message nor logs leak the token.
  const serialized = JSON.stringify(logs);
  assert.ok(!serialized.includes("token-invalid-secret"));
  assert.ok(!serialized.includes("token-max-attempts"));
});

test("backoff grows exponentially, caps, and classification is log-safe", () => {
  const db = new CrashDatabase(":memory:");
  const { push } = makePush(db, {
    random: () => 0.5,
    retryBaseMs: 1_000,
    retryMaxMs: 10_000,
  });
  assert.equal(push.computeBackoffMs(1), 1_000);
  assert.equal(push.computeBackoffMs(2), 2_000);
  assert.equal(push.computeBackoffMs(3), 4_000);
  assert.equal(push.computeBackoffMs(4), 8_000);
  assert.equal(push.computeBackoffMs(5), 10_000);
  assert.equal(push.computeBackoffMs(20), 10_000);
  db.close();

  assert.equal(
    classifyFcmError({ code: "messaging/registration-token-not-registered" }),
    "messaging/registration-token-not-registered",
  );
  assert.equal(classifyFcmError({ code: "ECONNRESET" }), "network/econnreset");
  assert.equal(classifyFcmError({ code: "app/network-error" }), "network");
  assert.equal(classifyFcmError(new Error("network timeout")), "network");
  // Arbitrary messages (which could contain a token) collapse to "unknown".
  assert.equal(classifyFcmError(new Error("failed for token abc:secret")), "unknown");
});

test("device lifecycle updates preferences and cancels pending rows on account switch", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const { push, sent } = makePush(db, { now: () => 10_000 });

  registerDevice(db, { token: "shared-device-token", playerId: "p1" });
  push.enqueueTemplate({
    template: "security_new_signin",
    operatorId: "op1",
    playerId: "p1",
    eventKey: "p1-evt",
  });
  assert.equal(db.listPushOutbox(10).filter((r) => r.status === "pending").length, 1);

  // Device signs in to another account before the queue drains.
  db.upsertDeviceToken({
    id: "d2",
    operatorId: "op1" as any,
    playerId: "p2" as any,
    token: "shared-device-token",
    platform: "android",
  });
  const row = db.getDeviceToken("shared-device-token");
  assert.equal(row.player_id, "p2");
  // Preferences reset to defaults for the new account.
  assert.equal(row.app_updates, 1);
  assert.equal(row.account_security, 1);
  // Previous player's pending notification is cancelled and never delivered.
  assert.equal(db.listPushOutbox(10)[0].status, "cancelled");
  await push.flush();
  assert.equal(sent.length, 0);

  // Preference updates only apply to the owning player.
  assert.equal(
    db.updateDeviceTokenPrefs({
      token: "shared-device-token",
      operatorId: "op1" as any,
      playerId: "p1" as any,
      appUpdates: false,
    }),
    null,
  );
  const updated = db.updateDeviceTokenPrefs({
    token: "shared-device-token",
    operatorId: "op1" as any,
    playerId: "p2" as any,
    appUpdates: false,
    accountSecurity: true,
  });
  assert.equal(updated.app_updates, 0);
  assert.equal(updated.account_security, 1);

  // Opted-out app updates are skipped.
  const res = push.enqueueTemplate({ template: "app_update_available", eventKey: "v2" });
  assert.equal(res.enqueued, 0);
  assert.equal(res.skipped, 1);

  // Token refresh keeps the same owner's preferences.
  db.upsertDeviceToken({
    id: "d3",
    operatorId: "op1" as any,
    playerId: "p2" as any,
    token: "shared-device-token",
    platform: "android",
  });
  assert.equal(db.getDeviceToken("shared-device-token").app_updates, 0);
});

test("notification service only enqueues the two push categories", async (t) => {
  const db = new CrashDatabase(":memory:");
  t.after(() => db.close());
  const { push, sent } = makePush(db, { now: () => 50_000 });
  const notifier = new NotificationService(db, { push });
  registerDevice(db, { token: "tok-notify" });

  notifier.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "win", title: "Won", body: "+10" });
  notifier.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "auto_stopped", title: "Stopped", body: "loss" });
  notifier.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "reality_check", title: "Break", body: "time" });
  notifier.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "promo", title: "Come back", body: "play now" });
  assert.equal(db.listPushOutbox(50).length, 0);

  notifier.notifyPlayer({ operatorId: "op1", playerId: "p1", type: "limits", title: "Limits", body: "changed" });
  notifier.notifyPlayer({
    operatorId: "op1",
    playerId: "p1",
    type: "account_status",
    title: "Blocked",
    body: "blocked",
    data: { status: "self_excluded" },
  });
  assert.equal(db.listPushOutbox(50).length, 2);
  await push.flush();
  assert.equal(sent.length, 2);
  assert.deepEqual(
    sent.map((s) => s.message.data.template).sort(),
    ["security_limits_changed", "security_self_excluded"],
  );
  // In-app titles/bodies never leak into the push payload.
  for (const s of sent) {
    assert.doesNotMatch(s.message.notification.title, /^Limits$|^Blocked$/);
  }
  // All notifications remain in-app.
  assert.equal(notifier.listForPlayer("op1", "p1").length, 6);
  await notifier.flush();
});

async function startApi(
  t: { after: (fn: () => unknown) => void },
  opts: { configurePush?: boolean } = {},
) {
  const saved: Record<string, string | undefined> = {};
  const setEnv = (key: string, value: string) => {
    if (!(key in saved)) saved[key] = process.env[key];
    process.env[key] = value;
  };
  setEnv("ADMIN_API_KEY", ADMIN_KEY);
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_REQUIRED;
  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op_default", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "player_1", operator_id: "op_default", currency: "INR", display_name: "p1" });
  const wallet = new WalletService(db, {});
  const { push, sent, logs } = makePush(db, { now: () => 100_000 });
  const notifier = new NotificationService(db, { push });
  let servedPush: PushService | undefined = push;
  if (opts.configurePush === false) {
    // Simulate an unconfigured deployment (no FCM credentials).
    servedPush = new PushService(db, { enabled: false, sender: { send: async () => "x" } });
  }
  const engine = {
    stopAutoSessionsForPlayer() {},
    stopAutoSession() {},
  };
  const app = createRestApi({
    db,
    wallet,
    engine: engine as any,
    config: DEFAULT_CONFIG,
    notifier,
    push: servedPush,
  });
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
  const baseUrl = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, { headers });
  return { baseUrl, db, push, servedPush, sent, logs, notifier, post, get };
}

test("device REST API stores prefs, enforces ownership and unregisters on logout", async (t) => {
  const api = await startApi(t);

  const config = await (await api.get("/v1/push/config")).json();
  assert.equal(config.data.nativePushEnabled, true);
  assert.deepEqual(config.data.categories, ["app_updates", "account_security"]);

  // Register with explicit switches.
  const reg = await api.post("/v1/push/device", {
    playerId: "player_1",
    token: "fcm-device-token-1",
    platform: "android",
    appUpdates: false,
    accountSecurity: true,
    appVersion: "1.0.0",
  });
  assert.equal(reg.status, 200);
  const regBody = await reg.json();
  assert.equal(regBody.data.registered, true);
  assert.equal(regBody.data.appUpdates, false);
  assert.equal(regBody.data.accountSecurity, true);
  assert.equal(regBody.data.token, undefined);

  const stored = api.db.getDeviceToken("fcm-device-token-1");
  assert.equal(stored.player_id, "player_1");
  assert.equal(stored.app_updates, 0);
  assert.equal(stored.account_security, 1);
  assert.equal(stored.app_version, "1.0.0");

  // Read back state without echoing the token.
  const lookup = await (await api.get("/v1/push/device?playerId=player_1&token=fcm-device-token-1")).json();
  assert.equal(lookup.data.registered, true);
  assert.equal(lookup.data.appUpdates, false);
  assert.equal(lookup.data.token, undefined);

  // Switch app updates back on.
  const prefs = await api.post("/v1/push/device/preferences", {
    playerId: "player_1",
    token: "fcm-device-token-1",
    appUpdates: true,
    accountSecurity: false,
  });
  assert.equal(prefs.status, 200);
  const prefsBody = await prefs.json();
  assert.equal(prefsBody.data.appUpdates, true);
  assert.equal(prefsBody.data.accountSecurity, false);

  // Another player cannot change, read or remove this device token.
  const foreignPrefs = await api.post("/v1/push/device/preferences", {
    playerId: "intruder",
    token: "fcm-device-token-1",
    appUpdates: false,
  });
  assert.equal(foreignPrefs.status, 404);
  const foreignLookup = await (await api.get("/v1/push/device?playerId=intruder&token=fcm-device-token-1")).json();
  assert.equal(foreignLookup.data.registered, false);
  const foreignRemoval = await api.post("/v1/push/device/unregister", {
    playerId: "intruder",
    token: "fcm-device-token-1",
  });
  assert.equal(foreignRemoval.status, 200);
  assert.equal((await foreignRemoval.json()).data.removed, false);
  assert.ok(api.db.getDeviceToken("fcm-device-token-1"));

  // Invalid payloads are rejected.
  assert.equal(
    (await api.post("/v1/push/device", { playerId: "player_1", token: "" })).status,
    422,
  );
  assert.equal(
    (await api.post("/v1/push/device", {
      playerId: "player_1",
      token: "bad\u0000token",
    })).status,
    422,
  );

  // Logout: the owner removes the token; pending deliveries are cancelled.
  api.push.enqueueTemplate({
    template: "security_new_signin",
    operatorId: "op_default",
    playerId: "player_1",
    eventKey: "logout-pending",
  });
  // account_security is off right now, so force a pending row via direct enqueue
  // after re-enabling.
  await api.post("/v1/push/device/preferences", {
    playerId: "player_1",
    token: "fcm-device-token-1",
    accountSecurity: true,
  });
  api.push.enqueueTemplate({
    template: "security_new_signin",
    operatorId: "op_default",
    playerId: "player_1",
    eventKey: "logout-pending-2",
  });
  const unreg = await api.post("/v1/push/device/unregister", {
    playerId: "player_1",
    token: "fcm-device-token-1",
  });
  assert.equal(unreg.status, 200);
  assert.equal((await unreg.json()).data.removed, true);
  assert.equal(api.db.getDeviceToken("fcm-device-token-1"), undefined);
  assert.ok(api.db.listPushOutbox(10).every((r) => r.status !== "pending"));
  await api.push.flush();
  assert.equal(api.sent.length, 0);
});

test("admin push endpoints are protected and only send fixed templates", async (t) => {
  const api = await startApi(t);
  const admin = { "x-admin-key": ADMIN_KEY };

  // Register two devices for player_1 and one for player_2.
  for (const [playerId, token] of [
    ["player_1", "tok-p1"],
    ["player_2", "tok-p2"],
  ] as const) {
    const res = await api.post("/v1/push/device", { playerId, token, platform: "android" });
    assert.equal(res.status, 200);
  }

  // Authentication required.
  assert.equal((await api.post("/v1/admin/push/app-update", { version: "1.1.0" })).status, 401);
  assert.equal((await api.post("/v1/admin/push/security-alert", { playerId: "player_1", template: "security_new_signin" })).status, 401);
  assert.equal((await api.get("/v1/admin/push/status")).status, 401);
  assert.equal((await api.get("/v1/admin/push/outbox")).status, 401);
  assert.equal((await api.post("/v1/admin/push/flush", {})).status, 401);

  // App-update broadcast to all devices; repeated call deduplicated.
  const update1 = await api.post("/v1/admin/push/app-update", { version: "1.1.0" }, admin);
  assert.equal(update1.status, 200);
  const updateBody = (await update1.json()).data;
  assert.equal(updateBody.enqueued, 2);
  assert.equal(updateBody.version, "1.1.0");
  const update2 = await api.post("/v1/admin/push/app-update", { version: "1.1.0" }, admin);
  assert.equal((await update2.json()).data.enqueued, 0);

  // Security alert rejects non-security templates and unknown templates.
  const badTemplate = await api.post(
    "/v1/admin/push/security-alert",
    { playerId: "player_1", template: "app_update_available" },
    admin,
  );
  assert.equal(badTemplate.status, 422);
  const unknownTemplate = await api.post(
    "/v1/admin/push/security-alert",
    { playerId: "player_1", template: "security_promo" },
    admin,
  );
  assert.equal(unknownTemplate.status, 422);

  const security = await api.post(
    "/v1/admin/push/security-alert",
    { playerId: "player_1", template: "security_account_blocked", eventKey: "block-1" },
    admin,
  );
  assert.equal(security.status, 200);
  assert.equal((await security.json()).data.enqueued, 1);
  // Same eventKey is idempotent.
  const repeat = await api.post(
    "/v1/admin/push/security-alert",
    { playerId: "player_1", template: "security_account_blocked", eventKey: "block-1" },
    admin,
  );
  assert.equal((await repeat.json()).data.enqueued, 0);

  // Delivering through the admin flush sends exactly three fixed messages.
  const flush = await api.post("/v1/admin/push/flush", {}, admin);
  assert.equal(flush.status, 200);
  assert.equal((await flush.json()).data.counts.sent, 3);
  assert.equal(api.sent.length, 3);
  for (const { message } of api.sent) {
    assert.ok(message.android.notification.channelId === "app_updates" || message.android.notification.channelId === "account_security");
    assert.equal(message.notification.title, PUSH_TEMPLATES[message.data.template].title);
    assert.equal(message.notification.body, PUSH_TEMPLATES[message.data.template].body);
  }

  // Outbox listing omits raw tokens and dedupe keys.
  const outbox = await (await api.get("/v1/admin/push/outbox", admin)).json();
  assert.equal(outbox.data.items.length, 3);
  const outboxText = JSON.stringify(outbox);
  assert.ok(!outboxText.includes("tok-p1"));
  assert.ok(!outboxText.includes("tok-p2"));
  assert.equal(outbox.data.items[0].token, undefined);
  assert.equal(outbox.data.items[0].dedupeKey, undefined);

  const status = await (await api.get("/v1/admin/push/status", admin)).json();
  assert.equal(status.data.configured, true);
  assert.equal(status.data.devices.total, 2);
  assert.equal(status.data.outbox.sent, 3);
  assert.ok(status.data.templates.every((tpl: any) => tpl.key.startsWith("app_update") || tpl.key.startsWith("security_")));
});

test("admin push endpoints refuse to send when FCM is not configured", async (t) => {
  const api = await startApi(t, { configurePush: false });
  const admin = { "x-admin-key": ADMIN_KEY };
  const config = await (await api.get("/v1/push/config")).json();
  assert.equal(config.data.nativePushEnabled, false);

  assert.equal(
    (await api.post("/v1/admin/push/app-update", { version: "2.0.0" }, admin)).status,
    503,
  );
  assert.equal(
    (
      await api.post(
        "/v1/admin/push/security-alert",
        { playerId: "player_1", template: "security_account_blocked" },
        admin,
      )
    ).status,
    503,
  );
  assert.equal((await api.post("/v1/admin/push/flush", {}, admin)).status, 503);
  // Device preference endpoints still work so the app can opt out cleanly.
  const reg = await api.post("/v1/push/device", {
    playerId: "player_1",
    token: "tok-unconfigured",
    appUpdates: true,
  });
  assert.equal(reg.status, 200);
});

test("block/unblock/limits REST actions enqueue fixed security pushes", async (t) => {
  const api = await startApi(t);
  await api.post("/v1/push/device", {
    playerId: "player_1",
    token: "tok-alerts",
    platform: "android",
  });
  const admin = { "x-admin-key": ADMIN_KEY };

  const blocked = await api.post(
    "/v1/admin/players/player_1/block",
    { reason: "test" },
    admin,
  );
  assert.equal(blocked.status, 200);
  const limits = await api.post(
    "/v1/admin/players/player_1/limits",
    { maxStake: "10.00" },
    admin,
  );
  assert.equal(limits.status, 200);
  const unblocked = await api.post("/v1/admin/players/player_1/unblock", {}, admin);
  assert.equal(unblocked.status, 200);

  await api.push.flush();
  const templates = api.sent.map((s) => s.message.data.template).sort();
  assert.deepEqual(templates, [
    "security_account_blocked",
    "security_account_unblocked",
    "security_limits_changed",
  ]);
  for (const { message } of api.sent) {
    assert.equal(message.android.notification.channelId, "account_security");
    // The free-form in-app reason/title/body never reach the push payload.
    assert.doesNotMatch(JSON.stringify(message), /reason|test|Limits updated/);
  }
});

test("account deletion removes push data, tokens and pending deliveries", async (t) => {
  const api = await startApi(t);
  const admin = { "x-admin-key": ADMIN_KEY };
  await api.post("/v1/push/device", {
    playerId: "player_1",
    token: "tok-delete-me",
    platform: "android",
  });
  await api.post("/v1/push/subscribe", {
    playerId: "player_1",
    endpoint: "https://push.example/delete-me",
    keys: { p256dh: "k", auth: "a" },
  });
  api.notifier.notifyPlayer({
    operatorId: "op_default",
    playerId: "player_1",
    type: "win",
    title: "Win",
    body: "+1",
  });
  const pending = await api.post(
    "/v1/admin/push/security-alert",
    { playerId: "player_1", template: "security_self_excluded" },
    admin,
  );
  assert.equal(pending.status, 200);

  // Confirmation is required.
  assert.equal(
    (await api.post("/v1/account/delete", { playerId: "player_1" })).status,
    422,
  );

  const deleted = await api.post("/v1/account/delete", {
    playerId: "player_1",
    confirm: "DELETE",
  });
  assert.equal(deleted.status, 200);
  const body = (await deleted.json()).data;
  assert.equal(body.deleted, true);
  assert.equal(body.pushTokensRemoved, 1);
  assert.equal(body.pushSubscriptionsRemoved, 1);

  assert.equal(api.db.getDeviceToken("tok-delete-me"), undefined);
  assert.equal(api.db.listPushSubscriptions("op_default" as any, "player_1" as any).length, 0);
  assert.equal(api.db.listNotifications("op_default" as any, "player_1" as any).length, 0);
  assert.ok(api.db.listPushOutbox(10).every((r) => r.status === "cancelled" || r.status === "sent"));
  const player = api.db.getPlayer("op_default", "player_1");
  assert.equal(player.status, "deleted");
  assert.equal(player.display_name, "Deleted player");
  await api.push.flush();
  assert.equal(api.sent.length, 0);
});
