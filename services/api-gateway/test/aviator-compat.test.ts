import { describe, it, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import { LEGACY_VIEW_TOKEN_TYPE } from "@gp/shared-types";
import { gatewayEnvSchema } from "../src/env.js";
import { buildGateway } from "../src/app.js";

const env = gatewayEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef",
  JWT_ACCESS_SECRET: "0123456789abcdef",
  JWT_REFRESH_SECRET: "0123456789abcdef",
  ADMIN_JWT_SECRET: "fedcba9876543210",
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

const LEGACY_SID = "legacy-session-1";
const legacyViewToken = jwt.sign(
  { sub: "user-legacy", sid: LEGACY_SID, type: LEGACY_VIEW_TOKEN_TYPE },
  env.JWT_ACCESS_SECRET,
  { algorithm: "HS256", issuer: "gp-auth", expiresIn: 900 },
);

type ProxyResult = { status: number; headers: Headers; body: string };
const proxyResult = (body: unknown): ProxyResult => ({
  status: 200,
  headers: new Headers({ "content-type": "application/json" }),
  body: JSON.stringify(body),
});

async function appWith(proxy = vi.fn(async () => proxyResult({ ok: true })), socketProxy = vi.fn(async () => proxyResult("ok"))) {
  const redis = new Redis();
  await redis.set(`session:${LEGACY_SID}`, "user-legacy");
  const app = await buildGateway({
    env,
    redis,
    proxy: proxy as never,
    socketProxy: socketProxy as never,
    responsibleGaming: async () => ({ allowed: true }),
  });
  return { app, proxy, socketProxy };
}

describe("legacy Aviator REST compatibility", () => {
  it("serves /api/my-info with a legacy view token instead of a bearer and injects the service token", async () => {
    const { app, proxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/my-info",
        headers: { "x-legacy-token": legacyViewToken },
        payload: { name: "someone-else" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
      const [url, init] = (proxy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://realtime:3004/internal/aviator/my-info");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
      expect(JSON.parse(String(init.body))).toEqual({ userId: "user-legacy" });
    } finally {
      await app.close();
    }
  });

  it("refuses /api/my-info after the view token's session is revoked", async () => {
    const { app, proxy } = await appWith();
    try {
      const before = await app.inject({
        method: "POST",
        url: "/api/my-info",
        headers: { "x-legacy-token": legacyViewToken },
        payload: {},
      });
      expect(before.statusCode).toBe(200);
      // this is what auth does on logout: the session key disappears while the
      // short-lived view token is still cryptographically valid
      const revoked = jwt.sign(
        { sub: "user-legacy", sid: "revoked-sid", type: LEGACY_VIEW_TOKEN_TYPE },
        env.JWT_ACCESS_SECRET,
        { algorithm: "HS256", issuer: "gp-auth", expiresIn: 900 },
      );
      const res = await app.inject({
        method: "POST",
        url: "/api/my-info",
        headers: { "x-legacy-token": revoked },
        payload: {},
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
      expect(proxy).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("refuses /api/my-info without the legacy view token", async () => {
    const { app, proxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/my-info",
        payload: { name: "player_1" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    ["/api/get-day-history", "day"],
    ["/api/get-month-history", "month"],
    ["/api/get-year-history", "year"],
  ])("maps %s to the %s history endpoint", async (path, period) => {
    const { app, proxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({ method: "GET", url: path });
      expect(res.statusCode).toBe(200);
      const [url, init] = (proxy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`http://realtime:3004/internal/aviator/history/${period}`);
      expect(init.method).toBe("GET");
      expect((init.headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
    } finally {
      await app.close();
    }
  });

  it("does not turn /api/* into a general upstream proxy", async () => {
    const { app, proxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({ method: "GET", url: "/api/internal/bets/place" });
      // Unknown /api paths are not public, so the auth hook stops them with 401;
      // either way nothing reaches an upstream service.
      expect([401, 404]).toContain(res.statusCode);
      expect(proxy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe("legacy Aviator Socket.IO polling", () => {
  it("forwards polling requests with every session param and the aviator marker", async () => {
    const { app, socketProxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({
        method: "GET",
        url: "/socket.io/?EIO=4&transport=polling&t=abc123",
      });
      expect(res.statusCode).toBe(200);
      const [url] = (socketProxy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
      const parsed = new URL(url);
      expect(parsed.pathname).toBe("/socket.io/");
      expect(parsed.searchParams.get("aviator")).toBe("1");
      expect(parsed.searchParams.get("EIO")).toBe("4");
      expect(parsed.searchParams.get("transport")).toBe("polling");
      expect(parsed.searchParams.get("t")).toBe("abc123");
    } finally {
      await app.close();
    }
  });

  it("forwards polling POST bodies", async () => {
    const { app, socketProxy } = await appWith(undefined, undefined);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/socket.io/?EIO=4&transport=polling&sid=s1",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        payload: "40",
      });
      expect(res.statusCode).toBe(200);
      const [, init] = (socketProxy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
      expect(init.body).toBe("40");
    } finally {
      await app.close();
    }
  });
});
