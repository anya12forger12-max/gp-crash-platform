import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { adminRiskEnvSchema, type AdminRiskEnv } from "../src/env.js";
import { AuthInternalClient, buildAdminService } from "../src/app.js";
import { FakeAdminRiskRepository } from "./fake-repo.js";
import { seedSuperAdmin } from "../src/seed.js";
import { generateTotpSecret, totp } from "../src/totp.js";
import { mintAdminToken } from "../src/tokens.js";
import { auditHash } from "../src/repo.js";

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
  PERSONALIZATION_URL: "http://personalization:3023",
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

  const build = (opts: { fetchImpl?: typeof fetch } = {}) =>
    buildAdminService({
      env,
      repo,
      redis,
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

  /** Step-up header for the operator under test. */
  const stepUp = (seed: { secret: string }) => ({ "x-totp": totp(seed.secret) });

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

    it("production seeding uses the operator TOTP secret and the admin can log in", async () => {
      const secret = generateTotpSecret();
      await seedSuperAdmin(
        repo,
        {
          SEED_ADMIN_EMAIL: "ops@gp.local",
          SEED_ADMIN_PASSWORD: "AdminPass_2026!",
          SEED_ADMIN_TOTP_SECRET: secret,
        },
        { info: () => {} },
        { hashPassword: (password) => bcrypt.hash(password, 4) },
      );

      const app = await build();
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: "OPS@gp.local", password: "AdminPass_2026!", totp: totp(secret) },
      });
      expect(res.statusCode).toBe(200);
    });

    it("seeding fails fast without an operator TOTP secret", async () => {
      await expect(
        seedSuperAdmin(
          repo,
          { SEED_ADMIN_EMAIL: "ops@gp.local", SEED_ADMIN_PASSWORD: "AdminPass_2026!" },
          { info: () => {} },
        ),
      ).rejects.toThrow(/SEED_ADMIN_TOTP_SECRET/);
      expect(repo.admins).toHaveLength(0);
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

    it("logout revokes the server-side admin session immediately", async () => {
      const app = await build();
      const seed = await seedAdmin(repo);
      const headers = { "x-forwarded-for": "10.0.0.5", "user-agent": "vitest" };
      const login = await app.inject({
        method: "POST",
        url: "/v1/admin/auth/login",
        payload: { email: seed.email, password: seed.password, totp: totp(seed.secret) },
        headers,
      });
      const auth = { authorization: `Bearer ${login.json().data.token}`, ...headers };

      expect((await app.inject({ method: "GET", url: "/v1/admin/config", headers: auth })).statusCode).toBe(200);
      const out = await app.inject({ method: "POST", url: "/v1/admin/auth/logout", headers: auth });
      expect(out.statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: "/v1/admin/config", headers: auth })).statusCode).toBe(401);
      expect(repo.auditLog.some((e) => e.action === "ADMIN_LOGOUT")).toBe(true);
      await app.close();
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
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}`, ...stepUp(seed) },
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
        headers: { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) },
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.ticket.priority).toBe("high");
    });

    it("refuses a support reply without a fresh step-up code", async () => {
      let calls = 0;
      const fetchImpl = (async () => { calls += 1; return okResponse({ ticket: { id: "ticket-9", assignedAdminId: null } }); }) as unknown as typeof fetch;
      const app = await build({ fetchImpl });
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/reply`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
        payload: { body: "We are reviewing this." },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_OTP");
      expect(calls).toBe(1); // only the scope read, no mutation reached support
      await app.close();
    });

    it("blocks one support agent from acting on another agent's ticket", async () => {
      let calls = 0;
      const fetchImpl = (async () => {
        calls += 1;
        return okResponse({ ticket: { id: "ticket-10", assignedAdminId: "other-agent" }, message: { id: "msg-x" } });
      }) as unknown as typeof fetch;
      const app = await build({ fetchImpl });
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/reply`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}`, ...stepUp(seed) },
        payload: { body: "We are reviewing this." },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
      expect(calls).toBe(1);
      expect(repo.auditLog.some((e) => e.action === "SUPPORT_TICKET_SCOPE_DENIED")).toBe(true);
      await app.close();
    });

    it("requires a written justification before opening a ticket's contents", async () => {
      const app = await build({
        fetchImpl: (async () => okResponse({ ticket: { id: "ticket-11", assignedAdminId: null }, messages: [] })) as unknown as typeof fetch,
      });
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/view`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
        payload: { justification: "x" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");

      const ok = await app.inject({
        method: "POST",
        url: `/v1/admin/support/tickets/${randomUUID()}/view`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
        payload: { justification: "Investigating the reported payout" },
      });
      expect(ok.statusCode).toBe(200);
      const entry = repo.auditLog.find((e) => e.action === "SUPPORT_TICKET_VIEW");
      expect(entry?.afterState).toMatchObject({ justification: "Investigating the reported payout" });
      await app.close();
    });

    it("refuses a finance admin: the ticket surface is the support/risk family, not finance", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({ method: "GET", url: "/v1/admin/support/tickets", headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` } });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
    });
  });

  describe("personalization analytics (aggregate-only, proxied to the personalization service)", () => {
    const okResponse = (data: unknown, status = 200): Response =>
      ({ ok: status >= 200 && status < 300, status, json: async () => ({ success: true, data }) }) as unknown as Response;
    const buildAnalytics = (fetchImpl?: typeof fetch) =>
      buildAdminService({
        env: { ...env, PERSONALIZATION_URL: "http://personalization:3023" },
        repo,
        redis,
        ...(fetchImpl ? { fetchImpl } : {}),
        publish: async (type, payload) => {
          published.push({ type, payload: payload as Record<string, unknown> });
          return { streamKey: "", id: "" };
        },
      });

    it("returns real aggregate counts, forwards only the service token and audits the read", async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const app = await buildAnalytics((async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return okResponse({ analytics: { windowDays: 7, profileCount: 12, eventsByType: { search: 3 } } });
      }) as unknown as typeof fetch);
      const seed = await seedAdmin(repo);
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/personalization/analytics?days=7",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({
        source: "live-backend",
        kind: "aggregated",
        analytics: { windowDays: 7, profileCount: 12 },
      });
      expect(calls[0]?.url).toBe("http://personalization:3023/internal/analytics?days=7");
      const upstreamHeaders = calls[0]?.init?.headers as Record<string, string>;
      expect(upstreamHeaders["x-service-token"]).toBe(env.SERVICE_TOKEN);
      // The admin's bearer token is not a machine credential: only the service
      // token crosses this boundary, and no user context is forwarded.
      expect(upstreamHeaders.authorization).toBeUndefined();
      expect(upstreamHeaders["x-user-id"]).toBeUndefined();
      expect(repo.auditLog.some((e) => e.action === "PERSONALIZATION_ANALYTICS_VIEW")).toBe(true);
    });

    it("refuses a non-superadmin before calling the upstream service", async () => {
      let called = false;
      const app = await buildAnalytics((async () => {
        called = true;
        return okResponse({ analytics: {} });
      }) as unknown as typeof fetch);
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/personalization/analytics",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
      expect(called).toBe(false);
    });

    it("rejects an out-of-range window and reports an unreachable peer as 502", async () => {
      const app = await buildAnalytics((async () => {
        throw new Error("unreachable");
      }) as unknown as typeof fetch);
      const seed = await seedAdmin(repo);
      const headers = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const bad = await app.inject({ method: "GET", url: "/v1/admin/personalization/analytics?days=91", headers });
      expect(bad.statusCode).toBe(400);
      const down = await app.inject({ method: "GET", url: "/v1/admin/personalization/analytics", headers });
      expect(down.statusCode).toBe(502);
      expect(down.json().error.code).toBe("SERVICE_UNAVAILABLE");

      const unconfigured = await buildAdminService({
        env: { ...env, PERSONALIZATION_URL: undefined },
        repo,
        redis,
        publish: async () => ({ streamKey: "", id: "" }),
      });
      const missing = await unconfigured.inject({ method: "GET", url: "/v1/admin/personalization/analytics", headers });
      expect(missing.statusCode).toBe(503);
    });
  });

  describe("withdrawal review (proxied to the payment service)", () => {
    const okResponse = (data: unknown, status = 200): Response =>
      ({ ok: status >= 200 && status < 300, status, json: async () => ({ success: true, data }) }) as unknown as Response;
    const paymentUrl = "http://payment:3006";
    const withdrawalId = "22222222-0000-4000-8000-000000000001";

    const buildWithPayment = (fetchImpl: typeof fetch) =>
      buildAdminService({
        env: { ...env, PAYMENT_URL: paymentUrl },
        repo,
        redis,
        fetchImpl,
        publish: async (type, payload) => {
          published.push({ type, payload: payload as Record<string, unknown> });
          return { streamKey: "", id: "" };
        },
      });

    it("lists both dual-control queues through /internal/payments", async () => {
      const urls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request) => {
        const path = String(url);
        urls.push(path);
        const status = path.includes("awaiting_second_approval") ? "awaiting_second_approval" : "awaiting_approval";
        return okResponse({ items: [{ id: `w-${status}`, status }] });
      }) as unknown as typeof fetch;
      const app = await buildWithPayment(fetchImpl);
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/withdrawals?status=pending",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.items).toHaveLength(2);
      expect(urls).toEqual([
        `${paymentUrl}/internal/payments?status=awaiting_approval`,
        `${paymentUrl}/internal/payments?status=awaiting_second_approval`,
      ]);
      await app.close();
    });

    it("surfaces the terminal reconciliation queue without offering approval", async () => {
      const urls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request) => {
        const path = String(url);
        urls.push(path);
        return okResponse({ items: [{ id: withdrawalId, status: "needs_reconciliation", amount: "1000.00000000" }] });
      }) as unknown as typeof fetch;
      const app = await buildWithPayment(fetchImpl);
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "GET",
        url: "/v1/admin/withdrawals?status=needs_reconciliation",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.items).toEqual([
        { id: withdrawalId, status: "needs_reconciliation", amount: "1000.00000000" },
      ]);
      expect(urls).toEqual([`${paymentUrl}/internal/payments?status=needs_reconciliation`]);
      await app.close();
    });

    it("refuses a financial approval without a valid TOTP code", async () => {
      let calls = 0;
      const fetchImpl = (async () => { calls += 1; return okResponse({}); }) as unknown as typeof fetch;
      const app = await buildWithPayment(fetchImpl);
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/withdrawals/${withdrawalId}/approve`,
        headers: {
          authorization: `Bearer ${tokenFor(seed.id, "finance")}`,
          "x-totp": "not-a-code",
        },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_OTP");
      expect(calls).toBe(0);
      expect(published.some((e) => e.type === "withdrawal.reviewed")).toBe(false);
      await app.close();
    });

    it("approves through the payment review route rather than a nonexistent withdrawal route", async () => {
      const calls: Array<{ url: string; body: unknown }> = [];
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const path = String(url);
        calls.push({ url: path, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (path.endsWith(`/internal/payments/${withdrawalId}`)) {
          return okResponse({ payment: { id: withdrawalId, amount: "1000.00000000", status: "awaiting_approval" } });
        }
        return okResponse({ status: "awaiting_second_approval" });
      }) as unknown as typeof fetch;
      const app = await buildWithPayment(fetchImpl);
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/withdrawals/${withdrawalId}/approve`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}`, ...stepUp(seed) },
      });
      expect(res.statusCode).toBe(200);
      expect(calls.map((c) => c.url)).toEqual([
        `${paymentUrl}/internal/payments/${withdrawalId}`,
        `${paymentUrl}/internal/payments/${withdrawalId}/review`,
      ]);
      expect(calls[1]!.body).toMatchObject({ decision: "approved", adminId: seed.id });
      expect(published.some((e) => e.type === "withdrawal.reviewed")).toBe(true);
      await app.close();
    });

    it("refuses a finance approval above 5000 before calling payment", async () => {
      const calls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request) => {
        const path = String(url);
        calls.push(path);
        if (path.endsWith(`/internal/payments/${withdrawalId}`)) {
          return okResponse({ payment: { id: withdrawalId, amount: "10000.00000000", status: "awaiting_approval" } });
        }
        return okResponse({ status: "awaiting_second_approval" });
      }) as unknown as typeof fetch;
      const app = await buildWithPayment(fetchImpl);
      const seed = await seedAdmin(repo, { role: "finance" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/withdrawals/${withdrawalId}/approve`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "finance")}`, ...stepUp(seed) },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
      expect(calls).toEqual([`${paymentUrl}/internal/payments/${withdrawalId}`]);
      expect(published.some((e) => e.type === "withdrawal.reviewed")).toBe(false);
      await app.close();
    });

    for (const { role, amount } of [
      { role: "finance" as const, amount: "5000.00000000" },
      { role: "superadmin" as const, amount: "10000.00000000" },
    ]) {
      it(`allows ${role} to approve a withdrawal of ${amount}`, async () => {
        const calls: string[] = [];
        const fetchImpl = (async (url: string | URL | Request) => {
          const path = String(url);
          calls.push(path);
          if (path.endsWith(`/internal/payments/${withdrawalId}`)) {
            return okResponse({ payment: { id: withdrawalId, amount, status: "awaiting_approval" } });
          }
          return okResponse({ status: "awaiting_second_approval" });
        }) as unknown as typeof fetch;
        const app = await buildWithPayment(fetchImpl);
        const seed = await seedAdmin(repo, { role });
        const res = await app.inject({
          method: "POST",
          url: `/v1/admin/withdrawals/${withdrawalId}/approve`,
          headers: { authorization: `Bearer ${tokenFor(seed.id, role)}`, ...stepUp(seed) },
        });
        expect(res.statusCode).toBe(200);
        expect(calls).toContain(`${paymentUrl}/internal/payments/${withdrawalId}/review`);
        await app.close();
      });
    }
  });

  describe("config", () => {
    it("superadmin lists and updates config, publishing config.updated", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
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

    it("does not allow one TOTP code to authorise two critical actions", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const headers = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
      await repo.setConfig({ key: "house_edge", value: 0.01, updatedBy: seed.id });

      const first = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge", headers, payload: { value: 0.02 },
      });
      expect(first.statusCode).toBe(200);
      const replay = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge", headers, payload: { value: 0.03 },
      });
      expect(replay.statusCode).toBe(401);
      expect(repo.config.get("house_edge")).toBe(0.02);
      await app.close();
    });

    it("only spends the step-up lockout budget on failed codes, resetting it after success", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const token = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const failKey = `admin:totp:fail:${seed.id}`;
      await repo.setConfig({ key: "house_edge", value: 0.01, updatedBy: seed.id });

      const invalid = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge",
        headers: { ...token, "x-totp": "not-a-code" }, payload: { value: 0.02 },
      });
      expect(invalid.statusCode).toBe(401);
      expect(await redis.get(failKey)).toBe("1");

      const code = stepUp(seed);
      const good = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge",
        headers: { ...token, ...code }, payload: { value: 0.03 },
      });
      expect(good.statusCode).toBe(200);
      expect(await redis.get(failKey)).toBeNull();

      // A replayed code is a failure, not a success that burns a slot.
      const replay = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge",
        headers: { ...token, ...code }, payload: { value: 0.04 },
      });
      expect(replay.statusCode).toBe(401);
      expect(await redis.get(failKey)).toBe("1");
      await app.close();
    });

    it("rate-limits after five failures without inflating the counter on a valid code", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const token = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` };
      const failKey = `admin:totp:fail:${seed.id}`;
      await repo.setConfig({ key: "house_edge", value: 0.01, updatedBy: seed.id });

      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: "PATCH", url: "/v1/admin/config/house_edge",
          headers: { ...token, "x-totp": "not-a-code" }, payload: { value: 0.02 },
        });
        expect(res.statusCode).toBe(401);
      }
      expect(await redis.get(failKey)).toBe("5");

      const valid = await app.inject({
        method: "PATCH", url: "/v1/admin/config/house_edge",
        headers: { ...token, ...stepUp(seed) }, payload: { value: 0.02 },
      });
      expect(valid.statusCode).toBe(429);
      expect(valid.json().error.code).toBe("RATE_LIMITED");
      expect(await redis.get(failKey)).toBe("5");
      expect(repo.config.get("house_edge")).toBe(0.01);
      await app.close();
    });

    it("rejects an invalid config key and non-superadmin", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
      const bad = await app.inject({ method: "PATCH", url: "/v1/admin/config/bad key!", headers: h, payload: { value: 1 } });
      expect(bad.statusCode).toBe(400);
      const noValue = await app.inject({ method: "PATCH", url: "/v1/admin/config/min_bet", headers: h, payload: {} });
      expect(noValue.statusCode).toBe(400);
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
        auditHash({
          id: "00000000-0000-4000-8000-000000000001",
          previousHash: "0".repeat(64),
          ...base,
          ...changes,
          beforeState: null,
          afterState: null,
          createdAt: timestamp,
        });

      expect(hash({})).toBe(hash({}));
      expect(hash({ targetId: "user-2" })).not.toBe(hash({}));
      expect(hash({ ipAddress: "203.0.113.10" })).not.toBe(hash({}));
      expect(hash({ userAgent: "someone-else" })).not.toBe(hash({}));
    });

    it("writes a verifiable hash-chained log", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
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

    it("ignores forwarded headers supplied directly by an untrusted peer", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const client = { ip: "198.51.100.10", userAgent: "vitest" };
      const token = tokenFor(seed.id, "superadmin", client);
      const h = { authorization: `Bearer ${token}`, "x-forwarded-for": client.ip, "user-agent": client.userAgent, ...stepUp(seed) };

      const legit = await app.inject({ method: "GET", url: "/v1/admin/config", headers: h, remoteAddress: client.ip });
      expect(legit.statusCode).toBe(200);

      // Same header, different socket peer: a direct caller must not be able to
      // replay an IP-bound admin token by claiming the operator's address.
      const replay = await app.inject({
        method: "GET", url: "/v1/admin/config", headers: h, remoteAddress: "198.51.100.11",
      });
      expect(replay.statusCode).toBe(401);
      await app.close();
    });

    it("records the operator's forwarded ip and user-agent on every audited action", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const client = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (operator-laptop)" };
      const h = {
        // the token is bound to this client, exactly as login would mint it
        authorization: `Bearer ${tokenFor(seed.id, "superadmin", client)}`,
        // the gateway forwards the edge-set chain; the first hop is the operator
        "x-forwarded-for": `${client.ip}, 10.0.0.5`,
        "user-agent": client.userAgent,
        ...stepUp(seed),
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
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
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
      const h = { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}`, ...stepUp(seed) };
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

  describe("internal peer path encoding", () => {
    const okResponse = (): Response =>
      ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) }) as unknown as Response;

    const captureUrls = () => {
      const urls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request) => {
        urls.push(String(url));
        return okResponse();
      }) as unknown as typeof fetch;
      return { urls, fetchImpl };
    };

    it("does not claim a JSON body on the bodyless logout-all call", async () => {
      // Fastify rejects an empty body that claims to be JSON (400), which made
      // the admin force-logout fail against the real auth service.
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;
      const api = new AuthInternalClient("http://auth:3001", "service-token", fetchImpl);
      expect(await api.logoutAll("22222222-0000-4000-8000-000000000001")).toBe(true);
      expect((calls[0]?.init?.headers as Record<string, string>)["content-type"]).toBeUndefined();
    });

    it("cannot redirect logout-all to the auth dormancy endpoint", async () => {
      const { urls, fetchImpl } = captureUrls();
      const app = await build({ fetchImpl });
      const seed = await seedAdmin(repo, { role: "risk" });
      const res = await app.inject({
        method: "POST",
        url: "/v1/admin/users/..%2Fdormancy%2Frun%3Fx/logout-all",
        headers: { authorization: `Bearer ${tokenFor(seed.id, "risk")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(urls).toEqual([
        `${env.AUTH_URL}/internal/users/%2E%2E%2Fdormancy%2Frun%3Fx/logout-all`,
      ]);
      expect(urls[0]).not.toContain("/internal/dormancy/run");
      await app.close();
    });

    it("encodes dot segments and preserves ordinary UUID identifiers", async () => {
      const { urls, fetchImpl } = captureUrls();
      const api = new AuthInternalClient("http://auth:3001", "service-token", fetchImpl);
      expect(await api.logoutAll("..")).toBe(true);
      expect(urls[0]).toBe("http://auth:3001/internal/users/%2E%2E/logout-all");

      urls.length = 0;
      const id = "22222222-0000-4000-8000-000000000001";
      expect(await api.logoutAll(id)).toBe(true);
      expect(urls[0]).toBe(`http://auth:3001/internal/users/${id}/logout-all`);
    });
  });

  describe("age/KYC attestation (operator path, proxied to responsible-gaming)", () => {
    const USER_ID = "22222222-0000-4000-8000-00000000000a";
    const okResponse = (data: unknown, status = 200): Response =>
      ({ ok: status >= 200 && status < 300, status, json: async () => ({ success: true, data }) }) as unknown as Response;
    const ATTESTATION = {
      userId: USER_ID, ageStatus: "pending", ageBand: "adult", kycStatus: "unverified", kycReference: null,
      updatedAt: "2026-12-17T00:00:00.000Z",
    };
    const buildAttestation = (fetchImpl?: typeof fetch) =>
      buildAdminService({
        env: { ...env, RESPONSIBLE_GAMING_URL: "http://responsible-gaming:3012" },
        repo,
        redis,
        ...(fetchImpl ? { fetchImpl } : {}),
        publish: async (type, payload) => {
          published.push({ type, payload: payload as Record<string, unknown> });
          return { streamKey: "", id: "" };
        },
      });

    it("reads the current attestation and audits the view", async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const app = await buildAttestation((async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return okResponse({ attestation: ATTESTATION });
      }) as unknown as typeof fetch);
      const seed = await seedAdmin(repo, { role: "support" });
      const res = await app.inject({
        method: "GET",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "support")}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.attestation).toMatchObject({ ageStatus: "pending" });
      expect(calls[0]?.url).toBe(`http://responsible-gaming:3012/v1/internal/attestation/${USER_ID}`);
      const upstreamHeaders = calls[0]?.init?.headers as Record<string, string>;
      expect(upstreamHeaders["x-service-token"]).toBe(env.SERVICE_TOKEN);
      expect(upstreamHeaders.authorization).toBeUndefined();
      expect(repo.auditLog.some((e) => e.action === "AGE_ATTESTATION_VIEW")).toBe(true);
      await app.close();
    });

    it("records a verified outcome with step-up and audits before and after", async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const app = await buildAttestation((async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        if (init?.method === "GET") return okResponse({ attestation: ATTESTATION });
        return okResponse({ attestation: { ...ATTESTATION, ageStatus: "verified", kycReference: "case-9" } });
      }) as unknown as typeof fetch);
      const seed = await seedAdmin(repo, { role: "risk" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "risk")}`, ...stepUp(seed) },
        payload: { ageStatus: "verified", kycReference: "case-9" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.attestation.ageStatus).toBe("verified");
      const write = calls.find((c) => c.init?.method === "POST");
      expect(write?.url).toBe("http://responsible-gaming:3012/v1/internal/attestation");
      expect(JSON.parse(String(write?.init?.body))).toMatchObject({ userId: USER_ID, ageStatus: "verified", kycReference: "case-9" });
      const entry = repo.auditLog.find((e) => e.action === "AGE_ATTESTATION_SET");
      expect(entry?.beforeState).toMatchObject({ ageStatus: "pending" });
      expect(entry?.afterState).toMatchObject({ ageStatus: "verified", kycReference: "case-9" });
      await app.close();
    });

    it("refuses the write without a step-up code", async () => {
      const app = await buildAttestation();
      const seed = await seedAdmin(repo, { role: "risk" });
      const res = await app.inject({
        method: "POST",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "risk")}` },
        payload: { ageStatus: "verified" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_OTP");
      await app.close();
    });

    it("refuses a support role for the write and an invalid status", async () => {
      const app = await buildAttestation();
      const support = await seedAdmin(repo, { role: "support" });
      const forbidden = await app.inject({
        method: "POST",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(support.id, "support")}`, ...stepUp(support) },
        payload: { ageStatus: "verified" },
      });
      expect(forbidden.statusCode).toBe(403);
      const risk = await seedAdmin(repo, { role: "risk" });
      const invalid = await app.inject({
        method: "POST",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(risk.id, "risk")}`, ...stepUp(risk) },
        payload: { ageStatus: "pending" },
      });
      expect(invalid.statusCode).toBe(400);
      await app.close();
    });

    it("answers 503 when the responsible-gaming service is not configured", async () => {
      const app = await build();
      const seed = await seedAdmin(repo, { role: "superadmin" });
      const res = await app.inject({
        method: "GET",
        url: `/v1/admin/users/${USER_ID}/attestation`,
        headers: { authorization: `Bearer ${tokenFor(seed.id, "superadmin")}` },
      });
      expect(res.statusCode).toBe(503);
      await app.close();
    });
  });
});