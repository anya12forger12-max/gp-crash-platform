import { describe, it, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import { JWT_AUDIENCE } from "@gp/shared-types";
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

type ProxyResult = { status: number; headers: Headers; body: string };
const proxyResult = (body: unknown): ProxyResult => ({
  status: 200,
  headers: new Headers({ "content-type": "application/json" }),
  body: JSON.stringify(body),
});

async function appWith(proxy = vi.fn(async () => proxyResult({ ok: true })), socketProxy = vi.fn(async () => proxyResult("ok"))) {
  const app = await buildGateway({
    env,
    redis: new Redis(),
    proxy: proxy as never,
    socketProxy: socketProxy as never,
    responsibleGaming: async () => ({ allowed: true }),
  });
  return { app, proxy, socketProxy };
}

describe("legacy Aviator REST compatibility", () => {
  it("binds /api/my-info to the bearer identity, not the display name", async () => {
    const { app, proxy } = await appWith(undefined, undefined);
    try {
      const anonymous = await app.inject({
        method: "POST",
        url: "/api/my-info",
        payload: { name: "player_1" },
      });
      expect(anonymous.statusCode).toBe(401);

      const token = jwt.sign({ sub: "user-42", role: "player" }, env.JWT_ACCESS_SECRET, { algorithm: "HS256", audience: JWT_AUDIENCE });
      const res = await app.inject({
        method: "POST",
        url: "/api/my-info",
        headers: { authorization: `Bearer ${token}` },
        payload: { name: "someone-else" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
      const [url, init] = (proxy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://realtime:3004/internal/aviator/my-info");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
      // The caller-supplied name is still forwarded for wire compatibility, but
      // the lookup must use the gateway-verified identity.
      expect((init.headers as Record<string, string>)["x-user-id"]).toBe("user-42");
      expect(JSON.parse(String(init.body))).toEqual({ name: "someone-else" });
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
      // The fixed compatibility surface answers 404 for everything it does not
      // map, instead of bouncing anonymous scanners through the player auth hook.
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe("NOT_FOUND");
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
