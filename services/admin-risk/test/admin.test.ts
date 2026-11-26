import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import type { EventBus } from "@gp/event-bus";
import { adminRiskEnvSchema, type AdminRiskEnv } from "../src/env.js";
import { buildAdminService } from "../src/app.js";
import { FakeAdminRiskRepository } from "./fake-repo.js";
import { generateTotpSecret, totp } from "../src/totp.js";
import { mintAdminToken } from "../src/tokens.js";
import { auditHash, auditHashForEntry, auditPayload } from "../src/repo.js";

const env: AdminRiskEnv = adminRiskEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  ADMIN_JWT_SECRET: "0123456789abcdef1234567890",
  ADMIN_JWT_TTL_MS: 900000,
  AUTH_URL: "http://localhost:3001",
  WALLET_URL: "http://localhost:3002",
  GAME_URL: "http://localhost:3003",
  SUPPORT_URL: "http://support:3015",
});

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

async function seedAdmin(repo: FakeAdminRiskRepository, overrides: { role?: "superadmin" | "finance" | "risk" | "support" } = {}) {
  const secret = generateTotpSecret();
  const id = randomUUID();
  const email = `admin-${id.slice(0, 8)}@gp.local`;
  const passwordHash = await bcrypt.hash("AdminPass_2026!", 4);
  await repo.createAdmin({ id, email, passwordHash, role: overrides.role ?? "superadmin", totpSecret: secret });
  return { id, email, secret, password: "AdminPass_2026!" };
}

describe("admin-risk-service", () => {
  let repo: FakeAdminRiskRepository;
  let redis: TypeRedis;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;

  beforeEach(async () => {
    repo = new FakeAdminRiskRepository();
    redis = makeRedis();
    await redis.flushall();
    published = [];
  });

  const build = (opts: { fetchImpl?: typeof fetch; env?: AdminRiskEnv; bus?: EventBus } = {}) =>
    buildAdminService({
      env: opts.env ?? env,
      repo,
      redis,
      bus: opts.bus,
      publish: async (type, payload) => {
        published.push({ type, payload: payload as Record<string, unknown> });
        return { streamKey: "", id: "" };
      },
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    });

  const tokenFor = (
    adminId: string,
    role: "superadmin" | "finance" | "risk" | "support",
    client: { ip?: string; userAgent?: string } = {},
  ) =>
    mintAdminToken(
      env.ADMIN_JWT_SECRET,
      // app.inject() defaults: no forwarded ip (falls back to 127.0.0.1) and user-agent "lightMyRequest"
      { adminId, role, ip: client.ip ?? "127.0.0.1", userAgent: client.userAgent ?? "lightMyRequest" },
      env.ADMIN_JWT_TTL_MS,
    );

  describe("health and auth", () => {
    it("GET /health returns ok", async () => {
      const app = await build();
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("ok");
    });

    it("login rejects missing fields", async () => {
      const app = await build();
      const res = await app.inject({ method: "POST", url: "/v1/admin/auth/login", payload: {} });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    });

    it("login rejects wrong password", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: "WrongPass!", totp: totp(seed.secret) },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
    });

    it("login rejects invalid TOTP", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: seed.password, totp: "000000" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_OTP");
    });

    it("login rejects inactive admins even with correct credentials", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      await repo.setActive(seed.id, false);
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: seed.password, totp: totp(seed.secret) },
      });
      expect(res.statusCode).toBe(401);
    });

    it("login succeeds with email+password+TOTP and mints a working token", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: seed.password, totp: totp(seed.secret) },
        headers: { "x-forwarded-for": "10.0.0.5", "user-agent": "vitest" },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.data.token).toBeTruthy();
      expect(body.data.admin.email).toBe(seed.email);
      expect(body.data.admin.role).toBe("superadmin");
      expect(repo.auditLog.some((e) => e.action === "ADMIN_LOGIN")).toBe(true);

      // token works on a protected route from the same ip/ua
      const me = await app.inject({
        method: "GET",
        url: "/v1/admin/config",
        headers: { authorization: `Bearer ${body.data.token}`, "x-forwarded-for": "10.0.0.5", "user-agent": "vitest" },
      });
      expect(me.statusCode).toBe(200);
    });

    it("login token is bound to client ip+ua — replay from another ip fails", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: seed.password, totp: totp(seed.secret) },
        headers: { "x-forwarded-for": "10.0.0.5", "user-agent": "chrome-win" },
      });
      const token = res.json().data.token as string;
      const other = await app.inject({
        method: "GET",
        url: "/v1/admin/config",
        headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "203.0.113.9", "user-agent": "chrome-win" },
      });
      expect(other.statusCode).toBe(401);
      const otherUa = await app.inject({
        method: "GET",
        url: "/v1/admin/config",
        headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.5", "user-agent": "curl" },
      });
      expect(otherUa.statusCode).toBe(401);
    });
  });

  describe("RBAC", () => {
    it("requires a bearer token", async () => {
      const app = await build();
      const res = await app.inject({ method: "GET", url: "/v1/admin/config" });
      expect(res.statusCode).toBe(401);
    });

    it("rejects a token for the wrong role (support cannot see config)", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/config",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
    });

    it("risk role can access risk flags and user status but not config", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "risk" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "risk")}` };
      const flags = await app.inject({ method: "GET", url: "/v1/admin/risk/flags", headers: h });
      expect(flags.statusCode).toBe(200);
      const config = await app.inject({ method: "GET", url: "/v1/admin/config", headers: h });
      expect(config.statusCode).toBe(403);
    });

    it("finance can see withdrawals but not flags", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "finance" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "finance")}` };
      const withdrawals = await app.inject({ method: "GET", url: "/v1/admin/withdrawals", headers: h });
      expect([200, 503]).toContain(withdrawals.statusCode); // 503 when payment peer unset
      const flags = await app.inject({ method: "GET", url: "/v1/admin/risk/flags", headers: h });
      expect(flags.statusCode).toBe(403);
    });

    it("rejects a token minted for a non-existent admin", async () => {
      const app = await build();
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/config",
        headers: { authorization: `Bearer ${tokenFor(randomUUID(), "superadmin")}` },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("withdrawal peer contract", () => {
    it("calls payment's real review endpoints with the admin's id", async () => {
      const calls: Array<{ url: string; method: string; body?: unknown }> = [];
      const okResponse = (data: unknown): Response =>
        new Response(JSON.stringify({ request_id: "req-1", success: true, data }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (url.includes("/internal/payments?")) return okResponse({ items: [] });
        if (url.endsWith("/approve") || url.endsWith("/reject")) return okResponse({ status: "completed" });
        return okResponse({ withdrawal: { id: "w-1", status: "awaiting_approval" } });
      }) as unknown as typeof fetch;

      const app = await build({
        env: { ...env, PAYMENT_URL: "http://payment:3006" },
        fetchImpl,
      });
      const seed = await seedAdmin(repo, { role: "finance" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "finance")}` };
      const id = randomUUID();

      expect((await app.inject({ method: "GET", url: "/v1/admin/withdrawals", headers: h })).statusCode).toBe(200);
      expect((await app.inject({ method: "POST", url: `/v1/admin/withdrawals/${id}/approve`, headers: h })).statusCode).toBe(200);
      expect((await app.inject({ method: "POST", url: `/v1/admin/withdrawals/${id}/reject`, headers: h })).statusCode).toBe(200);

      expect(calls.map((c) => c.url)).toEqual([
        "http://payment:3006/internal/payments?status=pending",
        `http://payment:3006/internal/payments/${id}`,
        `http://payment:3006/internal/payments/${id}/approve`,
        `http://payment:3006/internal/payments/${id}`,
        `http://payment:3006/internal/payments/${id}/reject`,
      ]);
      expect(calls[2]?.body).toEqual({ adminId: seed.id });
      expect(calls[4]?.body).toEqual({ adminId: seed.id });
      await app.close();
    });
  });

  describe("withdrawal event semantics", () => {
    it("does not publish a terminal withdrawal.reviewed for the first approval", async () => {
      const ok = (data: unknown): Response =>
        ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) as unknown as Response;
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/internal/payments?")) return ok({ items: [] });
        if (url.endsWith("/approve")) return ok({ status: "awaiting_second_approval", requiresSecondApproval: true });
        return ok({ withdrawal: { id: "w-1", status: "awaiting_approval" } });
      }) as unknown as typeof fetch;
      const app = await build({ env: { ...env, PAYMENT_URL: "http://payment:3006" }, fetchImpl });
      const seed = await seedAdmin(repo, { role: "finance" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "finance")}` };
      const res = await app.inject({ method: "POST", url: `/v1/admin/withdrawals/${randomUUID()}/approve`, headers: h });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe("awaiting_second_approval");
      expect(published.filter((p) => p.type === "withdrawal.reviewed")).toHaveLength(0);
      await app.close();
    });
  });

  describe("risk flags", () => {
    it("lists and updates flags, writing a hash-chained audit entry", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "risk" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "risk")}` };
      await repo.createFlag({ id: randomUUID(), userId: randomUUID(), type: "shared_device", details: { deviceId: "d1" } });
      const flagId = randomUUID();
      await repo.createFlag({ id: flagId, userId: randomUUID(), type: "abnormal_win", details: { multiplier: "25" } });

      const list = await app.inject({ method: "GET", url: "/v1/admin/risk/flags", headers: h });
      expect(list.statusCode).toBe(200);
      expect(list.json().data.flags).toHaveLength(2);

      const update = await app.inject({
        method: "PATCH",
        url: `/v1/admin/risk/flags/${flagId}`,
        headers: h,
        payload: { status: "reviewed" },
      });
      expect(update.statusCode).toBe(200);
      expect(update.json().data.flag.status).toBe("reviewed");
      expect(update.json().data.flag.reviewedBy).toBe(seed.id);
      expect(repo.auditLog.some((e) => e.action === "RISK_FLAG_UPDATE")).toBe(true);
    });

    it("rejects unknown flag status and missing flags", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "risk" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "risk")}` };
      const bad = await app.inject({ method: "PATCH", url: `/v1/admin/risk/flags/${randomUUID()}`, headers: h, payload: { status: "ban" } });
      expect(bad.statusCode).toBe(400);
      const missing = await app.inject({ method: "PATCH", url: `/v1/admin/risk/flags/${randomUUID()}`, headers: h, payload: { status: "dismissed" } });
      expect(missing.statusCode).toBe(404);
    });
  });

  describe("support tickets (proxied to the support service)", () => {
    const okResponse = (data: unknown, status = 200): Response =>
      ({ ok: status >= 200 && status < 300, status, json: async () => ({ success: true, data }) }) as unknown as Response;

    it("lists the ticket queue through the support service for a support-family admin", async () => {
      const app = await build({
        fetchImpl: (async () => okResponse({ tickets: [{ id: "ticket-1", status: "open" }] })) as unknown as typeof fetch,
      });
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({ method: "GET", url: "/v1/admin/support/tickets", headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` } });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.tickets).toHaveLength(1);
    });

    it("returns a ticket with its messages", async () => {
      const app = await build({
        fetchImpl: (async () => okResponse({ ticket: { id: "ticket-2", status: "open" }, messages: [{ id: "msg-1" }] })) as unknown as typeof fetch,
      });
      const seed = await seedAdmin(repo, { role: "risk" });
      const res = await app.inject({ method: "GET", url: `/v1/admin/support/tickets/${randomUUID()}`, headers: { authorization: `Bearer ${tokenFor(seed.id, "risk")}` } });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.ticket.id).toBe("ticket-2");
      expect(res.json().data.messages).toHaveLength(1);
    });

    it("proxies an agent reply and returns the posted message", async () => {
      const app = await build({
        fetchImpl: (async () => okResponse({ message: { id: "msg-9", body: "We are reviewing this." } })) as unknown as typeof fetch,
      });
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/reply`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
        payload: { body: "We are reviewing this." },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.message.body).toBe("We are reviewing this.");
      expect(repo.auditLog.some((e) => e.action === "SUPPORT_TICKET_REPLY")).toBe(true);
    });

    it("proxies escalation and returns the updated ticket", async () => {
      const app = await build({
        fetchImpl: (async () => okResponse({ ticket: { id: "ticket-3", priority: "high" } })) as unknown as typeof fetch,
      });
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/escalate`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` },
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.ticket.priority).toBe("high");
    });

    it("refuses a finance admin: the ticket surface is the support/risk family, not finance", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({ method: "GET", url: "/v1/admin/support/tickets", headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` } });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
    });
  });

  describe("config", () => {
    it("internal config read requires the service token", async () => {
      const app = await build();
      await repo.setConfig({ key: "house_edge", value: 0.01, updatedBy: "seed" });
      const ok = await app.inject({
        method: "GET",
        url: "/v1/admin/internal/config/house_edge",
        headers: { "x-service-token": env.SERVICE_TOKEN },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data.value).toBe(0.01);

      const bad = await app.inject({
        method: "GET",
        url: "/v1/admin/internal/config/house_edge",
        headers: { "x-service-token": "wrong-token" },
      });
      expect(bad.statusCode).toBe(401);
      expect(bad.json().error.code).toBe("UNAUTHORIZED");
      await app.close();
    });

    it("superadmin lists and updates config, publishing config.updated", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      await repo.setConfig({ key: "house_edge", value: 0.01, updatedBy: seed.id });

      const list = await app.inject({ method: "GET", url: "/v1/admin/config", headers: h });
      expect(list.statusCode).toBe(200);
      expect(list.json().data.config.house_edge).toBe(0.01);

      const update = await app.inject({ method: "PATCH", url: "/v1/admin/config/house_edge", headers: h, payload: { value: 0.02 } });
      expect(update.statusCode).toBe(200);
      expect(update.json().data.value).toBe(0.02);
      expect(repo.config.get("house_edge")).toBe(0.02);
      expect(repo.auditLog.some((e) => e.action === "CONFIG_CHANGE")).toBe(true);
      expect(published.some((e) => e.type === "config.updated" && e.payload.key === "house_edge" && e.payload.value === 0.02)).toBe(true);
    });

    it("rejects an invalid config key and non-superadmin", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const bad = await app.inject({ method: "PATCH", url: "/v1/admin/config/bad key!", headers: h, payload: { value: 1 } });
      expect(bad.statusCode).toBe(400);
      const noValue = await app.inject({ method: "PATCH", url: "/v1/admin/config/min_bet", headers: h, payload: {} });
      expect(noValue.statusCode).toBe(400);
    });
  });

  describe("event DLQ", () => {
    const fakeBus = () => ({
      readDlq: async (type: string) => [
        { streamId: "1-0", envelope: { id: "evt-1", type, payload: { betId: "b1" }, publishedAt: "now", error: "boom" } },
      ],
      dlqLength: async () => 1,
      replayDlq: async (_type: string, ids?: string[]) => ({ replayed: ids ?? ["1-0"], skipped: [] }),
    }) as unknown as EventBus;

    it("lets a superadmin inspect and replay dead letters, with required audit records", async () => {
      const app = await build({ bus: fakeBus() });
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };

      const list = await app.inject({ method: "GET", url: "/v1/admin/events/dlq?type=bet.placed", headers: h });
      expect(list.statusCode).toBe(200);
      expect(list.json().data).toMatchObject({ type: "bet.placed", count: 1 });
      expect(list.json().data.entries[0].envelope.error).toBe("boom");

      const replay = await app.inject({
        method: "POST",
        url: "/v1/admin/events/dlq/bet.placed/replay",
        headers: h,
        payload: { ids: ["1-0"] },
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.replayed).toEqual(["1-0"]);
      expect(repo.auditLog.some((e) => e.action === "EVENT_DLQ_VIEW")).toBe(true);
      expect(repo.auditLog.some((e) => e.action === "EVENT_DLQ_REPLAY")).toBe(true);
    });

    it("blocks unauthenticated and non-superadmin callers", async () => {
      const app = await build({ bus: fakeBus() });
      const seed = await seedAdmin(repo, { role: "finance" });
      const anonymous = await app.inject({ method: "GET", url: "/v1/admin/events/dlq?type=bet.placed" });
      expect(anonymous.statusCode).toBe(401);
      const forbidden = await app.inject({
        method: "POST",
        url: "/v1/admin/events/dlq/bet.placed/replay",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` },
        payload: {},
      });
      expect(forbidden.statusCode).toBe(403);
      expect(repo.auditLog.some((e) => e.action === "EVENT_DLQ_REPLAY")).toBe(false);
    });

    it("validates the event type and id list", async () => {
      const app = await build({ bus: fakeBus() });
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const badType = await app.inject({ method: "GET", url: "/v1/admin/events/dlq?type=bad%20type", headers: h });
      expect(badType.statusCode).toBe(400);
      const badIds = await app.inject({
        method: "POST",
        url: "/v1/admin/events/dlq/bet.placed/replay",
        headers: h,
        payload: { ids: [42] },
      });
      expect(badIds.statusCode).toBe(400);
    });
  });

  describe("users", () => {
    it("support role can view a user, risk can suspend and force-logout (AUTH_URL reachable fails gracefully)", async () => {
      const app = await build();
      const [support, risk] = [await seedAdmin(repo, { role: "support" }), await seedAdmin(repo, { role: "risk" })];
      const supportH = { authorization: `Bearer ${tokenFor(support.id, "support")}` };
      const riskH = { authorization: `Bearer ${tokenFor(risk.id, "risk")}` };
      const userId = randomUUID();

      // AUTH_URL points at localhost:3001 which is not running in tests → the
      // internal client returns null → 404 (user not resolvable) rather than crash.
      const view = await app.inject({ method: "GET", url: `/v1/admin/users/${userId}`, headers: supportH });
      expect(view.statusCode).toBe(404);

      const suspend = await app.inject({ method: "PATCH", url: `/v1/admin/users/${userId}/status`, headers: riskH, payload: { status: "suspended" } });
      expect(suspend.statusCode).toBe(404);
      const logout = await app.inject({ method: "POST", url: `/v1/admin/users/${userId}/logout-all`, headers: riskH });
      expect(logout.statusCode).toBe(502);
    });

    it("rejects invalid user status and blocks support from suspension", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "support" });
      const bad = await app.inject({
        method: "PATCH",
        url: `/v1/admin/users/${randomUUID()}/status`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
        payload: { status: "banned" },
      });
      expect(bad.statusCode).toBe(403); // role gate first
    });
  });

  describe("exposure and dashboard", () => {
    it("dashboard is reachable by any role (peers optional)", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/dashboard",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.currentRound).toBeNull();
    });

    it("exposure requires risk role and handles missing game peer", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "support" });
      const denied = await app.inject({
        method: "GET",
        url: "/v1/admin/exposure",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
      });
      expect(denied.statusCode).toBe(403);

      const risk = await seedAdmin(repo, { role: "risk" });
      const ok = await app.inject({
        method: "GET",
        url: "/v1/admin/exposure",
        headers: { authorization: `Bearer ${tokenFor(risk.id, "risk")}` },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data.totalExposure).toBe("0");
    });
  });

  describe("audit hash chain integrity", () => {
    it("commits the target and operator attribution into the hash", () => {
      /**
       * These columns are stored separately from the JSON state, so the hash
       * must fold them in explicitly: otherwise rewriting who was banned, or
       * from which address, leaves every link in the chain intact.
       */
      const base = {
        adminId: randomUUID(),
        action: "USER_BAN",
        targetResource: "user",
        targetId: "user-1",
        ipAddress: "203.0.113.9",
        userAgent: "operator-laptop",
      };
      const timestamp = "2026-11-23T00:00:00.000Z";
      const hash = (changes: Partial<typeof base>) =>
        auditHash("0".repeat(64), base.adminId, base.action, auditPayload({ ...base, ...changes }), timestamp);

      expect(hash({})).toBe(hash({}));
      expect(hash({ targetId: "user-2" })).not.toBe(hash({}));
      expect(hash({ ipAddress: "203.0.113.10" })).not.toBe(hash({}));
      expect(hash({ userAgent: "someone-else" })).not.toBe(hash({}));
    });

    it("keeps legacy rows verifiable without downgrading new ones", () => {
      const row = {
        adminId: randomUUID(),
        action: "USER_BAN",
        targetResource: "user",
        targetId: "user-1",
        ipAddress: "203.0.113.9",
        userAgent: "operator-laptop",
        beforeState: null,
        afterState: { banned: true },
        previousHash: "0".repeat(64),
        createdAt: "2026-11-23T00:00:00.000Z",
      };
      const legacyHash = auditHash(row.previousHash, row.adminId, row.action, auditPayload(row, 1), row.createdAt);
      expect(auditHashForEntry({ ...row, payloadVersion: 1 })).toBe(legacyHash);
      // the version is stored, so a verifier cannot downgrade a v2 row to the
      // weaker shape and make attribution tampering look legitimate
      expect(auditHashForEntry({ ...row, payloadVersion: 2 })).not.toBe(legacyHash);
    });

    it("writes a verifiable hash-chained log", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      await app.inject({ method: "PATCH", url: "/v1/admin/config/min_bet", headers: h, payload: { value: 2 } });
      await app.inject({ method: "PATCH", url: "/v1/admin/config/max_bet", headers: h, payload: { value: 500 } });

      const res = await app.inject({ method: "GET", url: "/v1/admin/audit-log?limit=10", headers: h });
      expect(res.statusCode).toBe(200);
      const entries = res.json().data.entries;
      expect(entries.length).toBeGreaterThanOrEqual(2); // 2 config changes (AUDIT_VIEW is written after reading)
      for (let i = 1; i < entries.length; i++) {
        expect(entries[i - 1].previousHash).toBe(entries[i].currentHash);
      }
    });

    it("records the operator's forwarded ip and user-agent on every audited action", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const client = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (operator-laptop)" };
      const h = {
        // the token is bound to this client, exactly as login would mint it
        authorization: `Bearer ${tokenFor(seed.id, "superadmin", client)}`,
        // the gateway forwards the single client address it resolved
        "x-forwarded-for": client.ip,
        "user-agent": client.userAgent,
      };
      await app.inject({ method: "PATCH", url: "/v1/admin/config/min_bet", headers: h, payload: { value: 2 } });

      const res = await app.inject({ method: "GET", url: "/v1/admin/audit-log?limit=10", headers: h });
      expect(res.statusCode).toBe(200);
      const entry = res.json().data.entries[0];
      // attribution must survive to the audit trail, not just the hash chain
      expect(entry.ipAddress).toBe("203.0.113.9");
      expect(entry.userAgent).toBe("Mozilla/5.0 (operator-laptop)");
      expect(entry.action).toBe("CONFIG_CHANGE");
    });

    it("fails a state-changing action whose audit record cannot be written", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      // simulate an audit-table outage (e.g. disk/db failure) mid-request
      const realAudit = repo.audit.bind(repo);
      repo.audit = async () => {
        throw new Error("audit table unavailable");
      };
      try {
        const res = await app.inject({ method: "PATCH", url: "/v1/admin/config/min_bet", headers: h, payload: { value: 2 } });
        // a financial change must never be reported as a success without a record
        expect(res.statusCode).toBeGreaterThanOrEqual(500);
        repo.audit = realAudit;
        const logged = await repo.listAudit(20);
        expect(logged.some((r) => r.action === "CONFIG_CHANGE")).toBe(false);
      } finally {
        repo.audit = realAudit;
      }
    });

    it("still serves a read action when the audit table is unavailable", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const realAudit = repo.audit.bind(repo);
      repo.audit = async () => {
        throw new Error("audit table unavailable");
      };
      try {
        // losing a read record must not take the admin console down
        const res = await app.inject({ method: "GET", url: "/v1/admin/config", headers: h });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.config).toBeDefined();
      } finally {
        repo.audit = realAudit;
      }
    });
  });
});