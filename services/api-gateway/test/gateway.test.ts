import { describe, it, expect, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import { gatewayEnvSchema } from "../src/env.js";
import { buildGateway, captureRawSignedBody, socketUpgradeRateLimit } from "../src/app.js";
import { JWT_AUDIENCE } from "@gp/shared-types";

const ADMIN_JWT_SECRET = "fedcba9876543210";

const env = gatewayEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef",
  JWT_ACCESS_SECRET: "0123456789abcdef",
  JWT_REFRESH_SECRET: "0123456789abcdef",
  ADMIN_JWT_SECRET,
  AUTH_URL: "http://auth:3001",
  WALLET_URL: "http://wallet:3002",
  GAME_URL: "http://game:3003",
  REALTIME_URL: "http://realtime:3004",
  HISTORY_URL: "http://history:3005",
  PAYMENT_URL: "http://payment:3006",
  VIP_URL: "http://vip:3007",
  REFERRAL_URL: "http://referral:3008",
  OTA_URL: "http://ota:3009",
  ADMIN_RISK_URL: "http://admin-risk:3010",
  CHAT_URL: "http://chat:3016",
  CODENAMES_URL: "http://codenames:3017",
  GAME_ENGINE_URL: "http://game-engine:3018",
  GIN_RUMMY_URL: "http://gin-rummy:3019",
  LEADERBOARD_URL: "http://leaderboard:3020",
  PICTIONARY_URL: "http://pictionary:3021",
});

const playerToken = jwt.sign(
  { sub: "user-123", role: "player", deviceId: "dev-1" },
  env.JWT_ACCESS_SECRET,
  { algorithm: "HS256", audience: JWT_AUDIENCE },
);

/** An admin token as minted by the admin-risk service (ADMIN_JWT_SECRET + type/role/issuer). */
const adminToken = (role = "risk", sub = "admin-1") =>
  jwt.sign(
    { type: "admin_access", role, fp: "fingerprint" },
    ADMIN_JWT_SECRET,
    { algorithm: "HS256", subject: sub, issuer: "gp-admin" },
  );

type ProxyFn = (url: string, init: RequestInit) => Promise<{ status: number; headers: Headers; body: string }>;

function fakeUpstream(reply: { status?: number; headers?: Record<string, string>; body?: string }): ProxyFn {
  return vi.fn(async (_url: string) => {
    return {
      status: reply.status ?? 200,
      headers: new Headers(reply.headers ?? {}),
      body: reply.body ?? JSON.stringify({ ok: true }),
    };
  }) as unknown as ProxyFn;
}

describe("api-gateway", () => {
  beforeEach(async () => {
    await new Redis().flushall();
  });

  it("responds on /v1/health (redis up)", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/v1/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.redis).toBe("up");
    expect(res.headers["x-request-id"]).toBeDefined();
    await app.close();
  });

  it("marks responses as non-cacheable unless the upstream set a policy", async () => {
    const redis = new Redis();
    await redis.set("session:sess-cache", "user-123");
    const token = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid: "sess-cache", type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: "gp-auth", audience: JWT_AUDIENCE },
    );
    const auth = { authorization: `Bearer ${token}` };

    const plain = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy: fakeUpstream({}) });
    const noPolicy = await plain.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(noPolicy.statusCode).toBe(200);
    expect(noPolicy.headers["cache-control"]).toBe("no-store");
    await plain.close();

    const withPolicy = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }), env, redis,
      proxy: fakeUpstream({ headers: { "cache-control": "public, max-age=15" } }),
    });
    const kept = await withPolicy.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(kept.headers["cache-control"]).toBe("public, max-age=15");
    await withPolicy.close();
  });

  it("serves the documented OpenAPI document anonymously at /docs", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/docs" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    // The spec is assembled from the checked-in service files, not a second
    // hand-maintained document at process.cwd(), which the image does not have.
    expect(res.json().openapi).toBe("3.0.3");
    expect(res.json().paths).toHaveProperty("/v1/health");
    expect(res.json().paths).toHaveProperty("/v1/payments/withdraw");
    await app.close();
  });

  it("reports /v1/health with redis down", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: { ping: async () => { throw new Error("down"); } } as never, proxy });
    const res = await app.inject({ method: "GET", url: "/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.redis).toBe("down");
    await app.close();
  });

  it("rejects an access token once its session has been revoked", async () => {
    const redis = new Redis();
    await redis.set("session:sess-live", "user-123");
    const token = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid: "sess-live" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", audience: JWT_AUDIENCE },
    );
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env,
      redis,
      proxy: fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) }),
    });

    const live = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } });
    expect(live.statusCode).toBe(200);

    // Auth deletes this key on logout, suspend and password reset.
    await redis.del("session:sess-live");
    const revoked = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } });
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("enforces issuer, token type and live sessions in staging, not only production", async () => {
    const staging = gatewayEnvSchema.parse({ ...env, NODE_ENV: "staging" });
    const redis = new Redis();
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: staging,
      redis,
      proxy: fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) }),
    });

    // A hand-minted token with the right secret but no issuer/type is refused
    // outside the test harness, even though it carries a sid.
    const loose = jwt.sign({ sub: "user-124", sid: "sess-stage", type: "access" }, env.JWT_ACCESS_SECRET);
    const wrongClaims = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${loose}` } });
    expect(wrongClaims.statusCode).toBe(401);

    // Correct claims still need the server-side session outside production too.
    const noSession = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${jwt.sign({ sub: "user-124", type: "access", sid: "sess-stage" }, env.JWT_ACCESS_SECRET, { issuer: "gp-auth", audience: JWT_AUDIENCE })}` } });
    expect(noSession.statusCode).toBe(401);

    await redis.set("session:sess-stage", "user-124");
    const ok = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${jwt.sign({ sub: "user-124", type: "access", sid: "sess-stage" }, env.JWT_ACCESS_SECRET, { issuer: "gp-auth", audience: JWT_AUDIENCE })}` } });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("rate limits invalid tokens by source IP instead of letting them bypass budgets", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const bad = "not-a-jwt";
    for (let i = 0; i < env.PUBLIC_RATE_LIMIT_MAX_REQUESTS; i++) {
      const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${bad}` } });
      expect(res.statusCode).toBe(401);
    }
    const flooded = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${bad}` } });
    expect(flooded.statusCode).toBe(429);
    expect(flooded.json().error.code).toBe("RATE_LIMITED");
    await app.close();
  });

  it("returns 401 when the bearer token is missing", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    expect(res.headers["x-request-id"]).toBeDefined();
    await app.close();
  });

  it("returns 401 on an invalid JWT", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: "Bearer nope.not.jwt" } });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("lets logged-out players use password recovery anonymously", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const forgot = await app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      payload: { login: "player_1" },
    });
    const reset = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login: "player_1", otp: "123456", newPassword: "new-pass-123" },
    });
    expect(forgot.statusCode).toBe(200);
    expect(reset.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://auth:3001/v1/auth/password/forgot",
      "http://auth:3001/v1/auth/password/reset",
    ]);
    await app.close();
  });

  it("rate limits password recovery per IP because it carries an OTP", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 1 },
      redis: new Redis(),
      proxy,
    });
    const attempt = () => app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      headers: { "x-forwarded-for": "198.51.100.7" },
      payload: { login: "player_1" },
    });
    expect((await attempt()).statusCode).toBe(200);
    expect((await attempt()).statusCode).toBe(429);
    await app.close();
  });

  it("proxies a public route without authentication", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ version: "1.0.0" }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/app/version" });
    expect(res.statusCode).toBe(200);
    expect(proxy).toHaveBeenCalledOnce();
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("/v1/app/version");
    await app.close();
  });

  it("lets logged-out players use password recovery anonymously", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const forgot = await app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      payload: { login: "player_1" },
    });
    const reset = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login: "player_1", otp: "123456", newPassword: "new-pass-123" },
    });
    expect(forgot.statusCode).toBe(200);
    expect(reset.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://auth:3001/v1/auth/password/forgot",
      "http://auth:3001/v1/auth/password/reset",
    ]);
    await app.close();
  });

  it("rate limits password recovery per IP because it carries an OTP", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 1 },
      redis: new Redis(),
      proxy,
    });
    const attempt = () => app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      headers: { "x-forwarded-for": "198.51.100.7" },
      payload: { login: "player_1" },
    });
    expect((await attempt()).statusCode).toBe(200);
    expect((await attempt()).statusCode).toBe(429);
    await app.close();
  });

  it("serves consolidated OpenAPI JSON anonymously at /docs", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/docs" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    const spec = res.json();
    expect(spec.openapi).toBe("3.0.3");
    expect(spec.paths).toHaveProperty("/v1/health");
    await app.close();
  });

  it("forwards query strings to the upstream", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/payments?limit=1&status=pending", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("/v1/payments?limit=1&status=pending");
    await app.close();
  });

  it("injects X-User-Id/X-Device-Id/X-Role for authenticated requests", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/wallet/balance",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const [, init] = calls[0] ?? ["", {} as RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["x-user-id"]).toBe("user-123");
    expect(headers["x-device-id"]).toBe("dev-1");
    expect(headers["x-user-role"]).toBe("player");
    await app.close();
  });

  it("forwards the Idempotency-Key header to balance-changing upstreams", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const key = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
    const res = await app.inject({
      method: "POST",
      url: "/v1/payments/withdraw",
      headers: { authorization: `Bearer ${playerToken}`, "idempotency-key": key },
      payload: { amount: "10", destination: {} },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const headers = calls[0]?.[1].headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe(key);
    await app.close();
  });

  it("rejects a player access token on /v1/admin/*", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/risk/summary",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("forwards an admin token to admin-risk without player identity headers", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ summary: {} }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const token = adminToken("risk");
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/risk/summary",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const [url, init] = calls[0] ?? ["", {} as RequestInit];
    expect(url).toContain("http://admin-risk:3010/v1/admin/risk/summary");
    const headers = init.headers as Record<string, string>;
    // the admin-risk service re-verifies the token + its ip/user-agent binding
    expect(headers["authorization"]).toBe(`Bearer ${token}`);
    expect(headers["x-user-id"]).toBeUndefined();
    expect(headers["x-user-role"]).toBeUndefined();
    await app.close();
  });

  it("forwards the operator's step-up code to admin-risk", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: { ok: true } }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const token = adminToken("support");
    const res = await app.inject({
      method: "POST",
      url: "/v1/admin/support/tickets/ticket-1/reply",
      headers: { authorization: `Bearer ${token}`, "x-totp": "123456" },
      payload: { body: "We are reviewing this." },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const headers = calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-totp"]).toBe("123456");
    await app.close();
  });

  it("ignores client-supplied forwarding headers from an untrusted peer", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: {
        authorization: `Bearer ${playerToken}`,
        "x-forwarded-for": "203.0.113.99",
        "x-real-ip": "203.0.113.99",
      },
      // A direct caller, not the nginx edge. Its forwarding headers must not
      // become its identity for audit logs, admin binding or rate limits.
      remoteAddress: "198.51.100.10",
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect((calls[0]?.[1]?.headers as Record<string, string>)["x-forwarded-for"]).toBe("198.51.100.10");
    await app.close();
  });

  it("rejects an admin token signed with the wrong secret", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const forged = jwt.sign({ type: "admin_access", role: "superadmin" }, "wrong-secret-value", {
      algorithm: "HS256",
      subject: "admin-1",
      issuer: "gp-admin",
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/config",
      headers: { authorization: `Bearer ${forged}` },
    });
    expect(res.statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects a player token that claims an admin role", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const escalated = jwt.sign(
      { sub: "user-123", type: "admin_access", role: "superadmin" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: "gp-admin" },
    );
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/config",
      headers: { authorization: `Bearer ${escalated}` },
    });
    expect(res.statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects an admin token with an unknown role", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/config",
      headers: { authorization: `Bearer ${adminToken("root")}` },
    });
    expect(res.statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns 401 when an admin route is called without a bearer token", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/admin/config" });
    expect(res.statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("503s admin routes when ADMIN_JWT_SECRET is unset", async () => {
    const proxy = fakeUpstream({});
    const unconfigured = { ...env, ADMIN_JWT_SECRET: undefined };
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: unconfigured, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/admin/config",
      headers: { authorization: `Bearer ${adminToken("superadmin")}` },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("lets /v1/admin/auth/login through without a bearer token", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ token: "t", success: true }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "POST",
      url: "/v1/admin/auth/login",
      payload: { email: "root@gp.test", password: "pw", totp: "123456" },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("http://admin-risk:3010/v1/admin/auth/login");
    await app.close();
  });

  describe("public path rate limiting", () => {
    const attempt = (url: string, ip?: string) => ({
      method: "POST" as const,
      url,
      payload: {},
      ...(ip ? { headers: { "x-forwarded-for": ip } } : {}),
    });

    it("rate limits /v1/auth/login per IP", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 3 },
        redis: new Redis(),
        proxy,
      });
      const first = await app.inject(attempt("/v1/auth/login", "198.51.100.1"));
      const second = await app.inject(attempt("/v1/auth/login", "198.51.100.1"));
      const third = await app.inject(attempt("/v1/auth/login", "198.51.100.1"));
      const fourth = await app.inject(attempt("/v1/auth/login", "198.51.100.1"));
      expect([first.statusCode, second.statusCode, third.statusCode]).toEqual([200, 200, 200]);
      expect(fourth.statusCode).toBe(429);
      expect(fourth.json().error.code).toBe("RATE_LIMITED");
      expect(Number(fourth.headers["retry-after"])).toBeGreaterThan(0);
      // the limiter blocks before the upstream is ever called
      expect(proxy).toHaveBeenCalledTimes(3);
      await app.close();
    });

    it("keeps a separate budget per client IP", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: new Redis(),
        proxy,
      });
      for (let i = 0; i < 2; i++) expect((await app.inject(attempt("/v1/auth/login", "198.51.100.1"))).statusCode).toBe(200);
      expect((await app.inject(attempt("/v1/auth/login", "198.51.100.1"))).statusCode).toBe(429);
      // a different client is unaffected by the first client's exhausted budget
      expect((await app.inject(attempt("/v1/auth/login", "198.51.100.2"))).statusCode).toBe(200);
      await app.close();
    });

    it("rate limits /v1/admin/auth/login per IP", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ token: "t" }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 1 },
        redis: new Redis(),
        proxy,
      });
      expect((await app.inject(attempt("/v1/admin/auth/login", "198.51.100.3"))).statusCode).toBe(200);
      const blocked = await app.inject(attempt("/v1/admin/auth/login", "198.51.100.3"));
      expect(blocked.statusCode).toBe(429);
      await app.close();
    });

    it("does not rate limit payment webhooks (bursty, signature-authenticated machine traffic)", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: new Redis(),
        proxy,
      });
      for (let i = 0; i < 12; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/payments/webhook/crypto",
          headers: { "x-forwarded-for": "198.51.100.4" },
          payload: { txid: `t${i}` },
        });
        expect(res.statusCode).toBe(200);
      }
      expect(proxy).toHaveBeenCalledTimes(12);
      await app.close();
    });

    it("forwards provider signature headers and the exact webhook bytes", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
      // A provider may use spacing and non-ASCII characters. Re-serialising this
      // body would change the bytes an HMAC was computed over.
      const raw = '{ "eventId": "evt-1", "memo": "café" }';
      const res = await app.inject({
        method: "POST",
        url: "/v1/payments/webhook/crypto",
        headers: {
          "content-type": "application/json",
          "x-signature": "sha256=provider-signature",
        },
        payload: raw,
      });
      expect(res.statusCode).toBe(200);
      const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
      const [, init] = calls[0] ?? ["", {} as RequestInit];
      const headers = init.headers as Record<string, string>;
      expect(headers["x-signature"]).toBe("sha256=provider-signature");
      expect(init.body).toBe(raw);
      await app.close();
    });

    it("rejects an oversized signed body before buffering it", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
      for (const url of ["/v1/payments/webhook/crypto", "/v1/operator/config"]) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: { "content-type": "application/json" },
          payload: "A".repeat(1024 * 1024 + 1),
        });
        expect(res.statusCode).toBe(413);
      }
      expect(proxy).not.toHaveBeenCalled();
      await app.close();
    });

    it("does not rate limit /v1/app/version (unauthenticated, NAT fan-out)", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ version: "1.0.0" }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: new Redis(),
        proxy,
      });
      for (let i = 0; i < 12; i++) {
        const res = await app.inject({
          method: "GET",
          url: "/v1/app/version",
          headers: { "x-forwarded-for": "198.51.100.5" },
        });
        expect(res.statusCode).toBe(200);
      }
      await app.close();
    });

    it("keeps the public budget separate from the authenticated one", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 1, RATE_LIMIT_MAX_REQUESTS: 5 },
        redis: new Redis(),
        proxy,
      });
      // exhaust the public budget from this IP
      expect((await app.inject(attempt("/v1/auth/login", "198.51.100.6"))).statusCode).toBe(200);
      expect((await app.inject(attempt("/v1/auth/login", "198.51.100.6"))).statusCode).toBe(429);
      // authenticated traffic from the same IP still has its own budget
      const authed = await app.inject({
        method: "GET",
        url: "/v1/wallet/balance",
        headers: { authorization: `Bearer ${playerToken}`, "x-forwarded-for": "198.51.100.6" },
      });
      expect(authed.statusCode).toBe(200);
      await app.close();
    });
  });

  it("keeps money routes on their own budget, so play cannot lock a player out of their own funds", async () => {
    /**
     * The general authenticated budget is per *user* and sized for the highest-volume
     * thing a player does, which is placing bets. Sharing one bucket between that and
     * withdrawing had two consequences.
     *
     * The obvious one: a player who plays hard consumed the same allowance as taking
     * money out, so ordinary play could rate-limit them out of their own funds.
     *
     * The one that matters more: the key is the user, so anyone holding a stolen token
     * could spend the owner's whole allowance with a hundred junk requests and lock them
     * out of every authenticated route -- withdrawals included. That is a cheap denial
     * of service against someone's access to their money.
     *
     * Money routes therefore get a much smaller budget of their own, classified with the
     * same responsible-gaming taxonomy that decides whether a route may move money at
     * all. A second hand-written list would drift from that one, and a path that escapes
     * the limiter is exactly the path that would escape.
     */
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: { ...env, RATE_LIMIT_MAX_REQUESTS: 5, MONEY_RATE_LIMIT_MAX_REQUESTS: 2 },
      redis: new Redis(),
      proxy,
    });

    const asPlayer = (url: string, method: "GET" | "POST" = "GET") => ({
      method,
      url,
      headers: { authorization: `Bearer ${playerToken}`, "x-forwarded-for": "198.51.100.9" },
    });

    // burn the whole play budget
    for (let i = 0; i < 5; i++) {
      expect((await app.inject(asPlayer("/v1/games/crash/current"))).statusCode).toBe(200);
    }
    expect((await app.inject(asPlayer("/v1/games/crash/current"))).statusCode).toBe(429);

    // and withdrawing is untouched: the exhausted play budget cannot reach it
    expect((await app.inject(asPlayer("/v1/payments/withdrawals", "POST"))).statusCode).toBe(200);
    expect((await app.inject(asPlayer("/v1/payments/withdrawals", "POST"))).statusCode).toBe(200);
    // but the money budget is real, and much the tighter of the two
    expect((await app.inject(asPlayer("/v1/payments/withdrawals", "POST"))).statusCode).toBe(429);
    await app.close();
  });

  it("keeps the gameplay budget separate from reads, so polling cannot lock out betting", async () => {
    /**
     * Play and reads used to share one counter, with only the *limit* varying
     * by class. The counter was still the sum of both, and the crash screen
     * polls /v1/games/crash/current once a second: 60 reads a minute spent the
     * entire 60/min gameplay budget before a single bet, so the first bet
     * after a minute of ordinary polling came back 429.
     */
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: { ...env, RATE_LIMIT_MAX_REQUESTS: 100, GAMEPLAY_RATE_LIMIT_MAX_REQUESTS: 2 },
      redis: new Redis(),
      proxy,
    });

    const asPlayer = (url: string, method: "GET" | "POST" = "GET") => ({
      method,
      url,
      headers: { authorization: `Bearer ${playerToken}`, "x-forwarded-for": "198.51.100.10" },
    });

    // well past the gameplay budget, entirely in reads
    for (let i = 0; i < 5; i++) {
      expect((await app.inject(asPlayer("/v1/games/crash/current"))).statusCode).toBe(200);
    }

    // betting has a budget of its own, and it is real
    expect((await app.inject(asPlayer("/v1/games/crash/bets", "POST"))).statusCode).toBe(200);
    expect((await app.inject(asPlayer("/v1/games/crash/bets", "POST"))).statusCode).toBe(200);
    expect((await app.inject(asPlayer("/v1/games/crash/bets", "POST"))).statusCode).toBe(429);

    // reads are unaffected by the exhausted gameplay budget
    expect((await app.inject(asPlayer("/v1/games/crash/current"))).statusCode).toBe(200);
    await app.close();
  });

  it("rate limits admin traffic per IP on its own budget", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, ADMIN_RATE_LIMIT_MAX_REQUESTS: 2 },
      redis: new Redis(),
      proxy,
    });
    const target = {
      method: "GET" as const,
      url: "/v1/admin/risk/flags",
      headers: { authorization: `Bearer ${adminToken("risk")}` },
    };
    expect((await app.inject(target)).statusCode).toBe(200);
    expect((await app.inject(target)).statusCode).toBe(200);
    const third = await app.inject(target);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe("RATE_LIMITED");
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    // the player budget is untouched by admin traffic
    const player = await app.inject({
      method: "GET",
      url: "/v1/wallet/balance",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(player.statusCode).toBe(200);
    await app.close();
  });

  it("routes /v1/user to the auth service (profile/settings are auth-owned)", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/user/profile",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("http://auth:3001/v1/user/profile");
    await app.close();
  });

  it("routes /v1/leaderboard to the dedicated leaderboard service", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: [] }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/leaderboard/crash?limit=10",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("http://leaderboard:3020/v1/leaderboard/crash?limit=10");
    await app.close();
  });

  it("keeps /v1/history on the history service", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: [] }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/history/bets?limit=2",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("http://history:3005/v1/history/bets?limit=2");
    await app.close();
  });

  it("keeps the aggregate leaderboard endpoints on history", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    for (const url of [
      "/v1/leaderboard/top-wins?period=month",
      "/v1/leaderboard/categorised?category=all",
      "/v1/leaderboard?period=weekly",
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${playerToken}` },
      });
      expect(res.statusCode).toBe(200);
      const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
      expect(calls.at(-1)?.[0]).toContain(`history:3005${url}`);
      expect(calls.at(-1)?.[0]).not.toContain("http://leaderboard:3020");
    }
    await app.close();
  });

  it("forwards an upstream validation error unchanged", async () => {
    const proxy = fakeUpstream({ status: 400, body: JSON.stringify({ success: false, error: { code: "VALIDATION_ERROR", message: "period must be day, month or year" } }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/leaderboard/top-wins?period=century",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("period=century");
    await app.close();
  });

  it("returns 429 with Retry-After when the rate limit is exceeded", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, RATE_LIMIT_MAX_REQUESTS: 2 },
      redis: new Redis(),
      proxy,
    });
    const target = { method: "GET" as const, url: "/v1/wallet/balance", headers: { authorization: `Bearer ${playerToken}` } };
    const first = await app.inject(target);
    const second = await app.inject(target);
    const third = await app.inject(target);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe("RATE_LIMITED");
    expect(third.headers["retry-after"]).toBeDefined();
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    await app.close();
  });

  it("returns 404 for an unknown route (authenticated)", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    const res = await app.inject({ method: "GET", url: "/v1/nope", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("returns 502 when the upstream is unreachable, only when it has a route", async () => {
    const proxy = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(502);
    await app.close();
  });

  it("mirrors the upstream status code and body", async () => {
    const proxy = fakeUpstream({ status: 422, body: JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "bad" } }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { authorization: `Bearer ${playerToken}` }, payload: {} });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("forwards the access token's session id as x-session-id", async () => {
    const proxy = fakeUpstream({});
    const redis = new Redis();
    await redis.set("session:session-9", "user-123");
    const withSid = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid: "session-9" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", audience: JWT_AUDIENCE },
    );
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { authorization: `Bearer ${withSid}` },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const headers = calls[0]?.[1].headers as Record<string, string>;
    expect(headers["x-session-id"]).toBe("session-9");
    await app.close();
  });

  it("does not invent a JSON content type for a bodyless POST", async () => {
    const proxy = fakeUpstream({});
    const redis = new Redis();
    await redis.set("session:session-9", "user-123");
    const withSid = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid: "session-9" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", audience: JWT_AUDIENCE },
    );
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { authorization: `Bearer ${withSid}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    const headers = calls[0]?.[1].headers as Record<string, string>;
    // Fastify answers 400 to an empty body labelled application/json.
    expect(headers["content-type"]).toBeUndefined();
    expect(calls[0]?.[1].body).toBeUndefined();
    await app.close();
  });

  it("serves anonymous /health and /ready probes", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis() });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/ready" })).statusCode).toBe(200);
    await app.close();
  });

  it("passes non-JSON upstream bodies through unchanged", async () => {
    const proxy = fakeUpstream({ status: 503, headers: { "content-type": "text/plain" }, body: "maintenance" });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: new Redis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toBe("maintenance");
    expect(res.headers["content-type"]).toContain("text/plain");
    await app.close();
  });

  it("passes the deposit amount to the responsible-gaming check", async () => {
    const seen: Array<{ path?: string; amount?: string }> = [];
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({
      responsibleGaming: async (opts) => { seen.push({ path: opts.path, amount: opts.amount }); return { allowed: true }; },
      env,
      redis: new Redis(),
      proxy,
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/payments/deposit/fiat",
      headers: { authorization: `Bearer ${playerToken}` },
      payload: { amount: "50000.00000000", currency: "USD", provider: "p2p" },
    });
    expect(res.statusCode).toBe(200);
    expect(seen[0]).toEqual({ path: "/v1/payments/deposit/fiat", amount: "50000.00000000" });
    await app.close();
  });

  it("passes the session id and bet stake to the responsible-gaming check", async () => {
    const sid = "session-rg";
    const redis = new Redis();
    await redis.set(`session:${sid}`, "user-123");
    const token = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", audience: JWT_AUDIENCE },
    );
    const seen: Array<{ sessionId?: string; amount?: string }> = [];
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: {} }) });
    const app = await buildGateway({
      responsibleGaming: async (opts) => {
        seen.push({ sessionId: opts.sessionId, amount: opts.amount });
        return { allowed: true };
      },
      env,
      redis,
      proxy,
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: { authorization: `Bearer ${token}` },
      payload: { roundId: "r-1", amount: "25.00000000", idempotencyKey: "bet-key-1234" },
    });
    expect(res.statusCode).toBe(200);
    expect(seen[0]).toEqual({ sessionId: sid, amount: "25.00000000" });
    await app.close();
  });

  it("scopes the WebSocket upgrade budget per client IP", async () => {
    const redis = new Redis();
    const limit = socketUpgradeRateLimit(redis, { ...env, RATE_LIMIT_MAX_REQUESTS: 2 });
    expect((await limit("198.51.100.1")).allowed).toBe(true);
    expect((await limit("198.51.100.1")).allowed).toBe(true);
    expect((await limit("198.51.100.1")).allowed).toBe(false);
    // a different client must not inherit the first client's exhausted budget
    expect((await limit("198.51.100.2")).allowed).toBe(true);
  });
});

describe("raw signed body buffering", () => {
  it("preserves the exact bytes of a normal body", async () => {
    const raw = '{ "eventId": "evt-2", "memo": "café" }';
    expect((await captureRawSignedBody(raw)).toString("utf8")).toBe(raw);
    expect((await captureRawSignedBody(Buffer.from(raw))).toString("utf8")).toBe(raw);
  });

  it("stops reading a chunked stream as soon as the cap is exceeded", async () => {
    let chunksRead = 0;
    async function* chunked(): AsyncGenerator<Buffer> {
      chunksRead++;
      yield Buffer.alloc(600, 65);
      chunksRead++;
      yield Buffer.alloc(600, 66);
      chunksRead++;
      yield Buffer.alloc(600, 67); // must never be consumed
    }
    await expect(captureRawSignedBody(chunked(), 1000)).rejects.toMatchObject({ statusCode: 413 });
    expect(chunksRead).toBe(2);
  });
});