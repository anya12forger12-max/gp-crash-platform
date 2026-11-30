import { describe, it, expect, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import type RedisClient from "ioredis";
import { LEGACY_VIEW_TOKEN_TYPE } from "@gp/shared-types";
import { gatewayEnvSchema } from "../src/env.js";
import { buildGateway, socketUpgradeRateLimit } from "../src/app.js";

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
});

const TEST_SID = "session-user-123";
const LEGACY_SID = "session-user-legacy";
const playerToken = jwt.sign(
  { sub: "user-123", role: "player", deviceId: "dev-1", sid: TEST_SID, type: "access" },
  env.JWT_ACCESS_SECRET,
  { algorithm: "HS256", issuer: "gp-auth" },
);

/** Access tokens now require a live session marker; seed the ones tests use. */
function liveRedis(): RedisClient {
  const redis = new Redis() as unknown as RedisClient;
  void redis.set(`session:${TEST_SID}`, "user-123");
  void redis.set(`session:${LEGACY_SID}`, "user-legacy");
  return redis;
}

/** An admin token as minted by the admin-risk service (ADMIN_JWT_SECRET + type/role/issuer). */
const adminToken = (role = "risk", sub = "admin-1") =>
  jwt.sign(
    { type: "admin_access", role, fp: "fingerprint" },
    ADMIN_JWT_SECRET,
    { algorithm: "HS256", subject: sub, issuer: "gp-admin" },
  );

/** The scoped token realtime mints after a legacy socket completes `enterRoom`. */
const legacyViewToken = (sub = "user-legacy", ttlSeconds = 900, sid = LEGACY_SID) =>
  jwt.sign({ sub, sid, type: LEGACY_VIEW_TOKEN_TYPE }, env.JWT_ACCESS_SECRET, {
    algorithm: "HS256",
    issuer: "gp-auth",
    expiresIn: ttlSeconds,
  });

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
    await liveRedis().flushall();
  });

  it("responds on /v1/health (redis up)", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    const res = await app.inject({ method: "GET", url: "/v1/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.redis).toBe("up");
    expect(res.headers["x-request-id"]).toBeDefined();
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

  it("returns 401 when the bearer token is missing", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    expect(res.headers["x-request-id"]).toBeDefined();
    await app.close();
  });

  it("returns 401 on an invalid JWT", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: "Bearer nope.not.jwt" } });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("proxies a public route without authentication", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ version: "1.0.0" }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/app/version" });
    expect(res.statusCode).toBe(200);
    expect(proxy).toHaveBeenCalledOnce();
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("/v1/app/version");
    await app.close();
  });

  it("serves the rules disclosure anonymously and routes it to the game service", async () => {
    const proxy = fakeUpstream({
      body: JSON.stringify({ success: true, data: { game: "crash", rtp: { declared: "99" } } }),
    });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/games/rules" });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.game).toBe("crash");
    expect(proxy).toHaveBeenCalledOnce();
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain(`${env.GAME_URL}/v1/games/rules`);
    const headers = (calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headers["x-user-id"]).toBeUndefined();
    await app.close();
  });

  it("injects X-User-Id/X-Device-Id/X-Role for authenticated requests", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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

  it("forwards the full query string to the upstream", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/history/bets?cursor=abc&limit=25&status=settled",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("/v1/history/bets?cursor=abc&limit=25&status=settled");
    await app.close();
  });

  it("rejects a player access token on /v1/admin/*", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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

  it("rejects an admin token signed with the wrong secret", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/admin/config" });
    expect(res.statusCode).toBe(401);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("503s admin routes when ADMIN_JWT_SECRET is unset", async () => {
    const proxy = fakeUpstream({});
    const unconfigured = { ...env, ADMIN_JWT_SECRET: undefined };
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: unconfigured, redis: liveRedis(), proxy });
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
        redis: liveRedis(),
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
        redis: liveRedis(),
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
        redis: liveRedis(),
        proxy,
      });
      expect((await app.inject(attempt("/v1/admin/auth/login", "198.51.100.3"))).statusCode).toBe(200);
      const blocked = await app.inject(attempt("/v1/admin/auth/login", "198.51.100.3"));
      expect(blocked.statusCode).toBe(429);
      await app.close();
    });

    it("rate limits password recovery per IP (OTP cooldown alone allows cross-account flooding)", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: liveRedis(),
        proxy,
      });
      for (const path of ["/v1/auth/password/forgot", "/v1/auth/password/reset"]) {
        const ip = path.endsWith("forgot") ? "198.51.100.31" : "198.51.100.32";
        expect((await app.inject(attempt(path, ip))).statusCode).toBe(200);
        expect((await app.inject(attempt(path, ip))).statusCode).toBe(200);
        const blocked = await app.inject(attempt(path, ip));
        expect(blocked.statusCode).toBe(429);
        expect(blocked.json().error.code).toBe("RATE_LIMITED");
      }
      expect(proxy).toHaveBeenCalledTimes(4);
      await app.close();
    });

    it("does not rate limit payment webhooks (bursty, signature-authenticated machine traffic)", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ success: true }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: liveRedis(),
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

    it("does not rate limit /v1/app/version (unauthenticated, NAT fan-out)", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ version: "1.0.0" }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, PUBLIC_RATE_LIMIT_MAX_REQUESTS: 2 },
        redis: liveRedis(),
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
        redis: liveRedis(),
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
      redis: liveRedis(),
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
      redis: liveRedis(),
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
      redis: liveRedis(),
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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

  it("routes /v1/leaderboard to the history service", async () => {
    const proxy = fakeUpstream({ body: JSON.stringify({ success: true, data: [] }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({
      method: "GET",
      url: "/v1/leaderboard?period=daily",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toContain("http://history:3005/v1/leaderboard");
    await app.close();
  });

  it("returns 429 with Retry-After when the rate limit is exceeded", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env: { ...env, RATE_LIMIT_MAX_REQUESTS: 2 },
      redis: liveRedis(),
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
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    const res = await app.inject({ method: "GET", url: "/v1/nope", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("returns 502 when the upstream is unreachable, only when it has a route", async () => {
    const proxy = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${playerToken}` } });
    expect(res.statusCode).toBe(502);
    await app.close();
  });

  it("mirrors the upstream status code and body", async () => {
    const proxy = fakeUpstream({ status: 422, body: JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "bad" } }) });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    const res = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { authorization: `Bearer ${playerToken}` }, payload: {} });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("forwards the access token's session id as x-session-id", async () => {
    const proxy = fakeUpstream({});
    const withSid = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid: "session-9", type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: "gp-auth" },
    );
    const redis = liveRedis();
    await redis.set("session:session-9", "user-123");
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

  it("forwards webhook bodies verbatim so provider HMAC survives", async () => {
    const proxy = fakeUpstream({});
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
    // Deliberately non-canonical JSON: whitespace and a different key order
    // than JSON.stringify would produce. The signature is over these bytes.
    const raw = '{ "amount" : "10.00000000",\n  "txid": "abc" }';
    const res = await app.inject({
      method: "POST",
      url: "/v1/payments/webhook/crypto",
      headers: { "content-type": "application/json" },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
    expect(calls[0]?.[1].body).toBe(raw);
    await app.close();
  });

  it("rejects a token whose session was revoked", async () => {
    const proxy = fakeUpstream({});
    const sid = "session-revoked";
    const token = jwt.sign(
      { sub: "user-123", role: "player", deviceId: "dev-1", sid, type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: "gp-auth" },
    );
    const redis = liveRedis();
    await redis.set(`session:${sid}`, "user-123");
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy });
    const allowed = await app.inject({
      method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` },
    });
    expect(allowed.statusCode).toBe(200);
    // Logout deletes this key in auth; the very next request must fail.
    await redis.del(`session:${sid}`);
    const denied = await app.inject({
      method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` },
    });
    expect(denied.statusCode).toBe(401);
    expect(denied.json().error.message).toMatch(/revoked/i);
    expect(proxy).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("rejects a refresh token presented as an access token", async () => {
    const refreshAsAccess = jwt.sign(
      { sub: "user-123", type: "refresh", sid: "s1", role: "player", deviceId: "dev-1" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: "gp-auth" },
    );
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    const res = await app.inject({
      method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${refreshAsAccess}` },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("serves anonymous /health and /ready probes", async () => {
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis() });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/ready" })).statusCode).toBe(200);
    await app.close();
  });

  it("passes non-JSON upstream bodies through unchanged", async () => {
    const proxy = fakeUpstream({ status: 503, headers: { "content-type": "text/plain" }, body: "maintenance" });
    const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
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
      redis: liveRedis(),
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

  describe("legacy /api/my-info session binding", () => {
    const postMyInfo = (headers: Record<string, string> = {}) => ({
      method: "POST" as const,
      url: "/api/my-info",
      headers: { "content-type": "application/json", ...headers },
      payload: { name: "someone-else", userId: "attacker" },
    });

    it("requires a verified legacy view token and forwards only its userId", async () => {
      const proxy = fakeUpstream({ body: JSON.stringify({ status: true, data: [] }) });
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
      const res = await app.inject(postMyInfo({ "x-legacy-token": legacyViewToken("user-legacy") }));
      expect(res.statusCode).toBe(200);
      const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
      expect(calls[0]?.[0]).toBe("http://realtime:3004/internal/aviator/my-info");
      expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({ userId: "user-legacy" });
      // a caller-supplied name/id must never override the verified token
      expect(String(calls[0]?.[1].body)).not.toContain("attacker");
      expect(String(calls[0]?.[1].body)).not.toContain("someone-else");
      await app.close();
    });

    it("rejects a view token whose session has been revoked", async () => {
      const proxy = fakeUpstream({});
      const redis = liveRedis();
      // logout deletes `session:<sid>`; the 15-minute token must not outlive it
      const token = legacyViewToken("user-legacy", 900, "revoked-legacy-sid");
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy });
      const res = await app.inject(postMyInfo({ "x-legacy-token": token }));
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
      expect(proxy).not.toHaveBeenCalled();
      await app.close();
    });

    it("rejects a view token minted for another user's session", async () => {
      const proxy = fakeUpstream({});
      const redis = liveRedis();
      const token = legacyViewToken("someone-else", 900, TEST_SID);
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis, proxy });
      const res = await app.inject(postMyInfo({ "x-legacy-token": token }));
      expect(res.statusCode).toBe(401);
      expect(proxy).not.toHaveBeenCalled();
      await app.close();
    });

    it("rejects a missing token before calling realtime", async () => {
      const proxy = fakeUpstream({});
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
      const res = await app.inject(postMyInfo());
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
      expect(proxy).not.toHaveBeenCalled();
      await app.close();
    });

    it.each([
      ["an ordinary access token", () => jwt.sign({ sub: "user-legacy", type: "access" }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", issuer: "gp-auth" })],
      ["a token with a forged signature", () => jwt.sign({ sub: "user-legacy", type: LEGACY_VIEW_TOKEN_TYPE }, "wrong-secret-value", { algorithm: "HS256", issuer: "gp-auth" })],
      ["a session-less view token", () => jwt.sign({ sub: "user-legacy", type: LEGACY_VIEW_TOKEN_TYPE }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", issuer: "gp-auth", expiresIn: 900 })],
      ["an expired token", () => legacyViewToken("user-legacy", -10)],
    ])("rejects %s", async (_label, makeToken) => {
      const proxy = fakeUpstream({});
      const app = await buildGateway({ responsibleGaming: async () => ({ allowed: true }), env, redis: liveRedis(), proxy });
      const res = await app.inject(postMyInfo({ "x-legacy-token": makeToken() }));
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
      expect(proxy).not.toHaveBeenCalled();
      await app.close();
    });
  });

  it("scopes the WebSocket upgrade budget per client IP", async () => {
    const redis = liveRedis();
    const limit = socketUpgradeRateLimit(redis, { ...env, RATE_LIMIT_MAX_REQUESTS: 2 });
    expect((await limit("198.51.100.1")).allowed).toBe(true);
    expect((await limit("198.51.100.1")).allowed).toBe(true);
    expect((await limit("198.51.100.1")).allowed).toBe(false);
    // a different client must not inherit the first client's exhausted budget
    expect((await limit("198.51.100.2")).allowed).toBe(true);
  });
});