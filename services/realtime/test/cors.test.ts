import { describe, expect, it } from "vitest";
import type { EventBus } from "@gp/event-bus";

import { allowedOrigin, parseOrigins } from "../src/cors.js";
import { realtimeCorsOrigins, realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { buildRealtimeService } from "../src/app.js";

class FakeBus {
  async subscribe() { return async () => undefined; }
  async subscribeChannel() { return async () => undefined; }
  async ping() { return true; }
  async close() { /* noop */ }
  asBus(): EventBus { return this as unknown as EventBus; }
}

describe("realtime env CORS origins", () => {
  const base = {
    REDIS_URL: "redis://localhost:6379",
    JWT_ACCESS_SECRET: "0123456789abcdef0123456789",
    SERVICE_TOKEN: "0123456789abcdef0123456789",
  };

  it("refuses a wildcard in production", () => {
    const env = realtimeEnvSchema.parse({ ...base, NODE_ENV: "production", CORS_ORIGIN: "*" });
    expect(() => realtimeCorsOrigins(env)).toThrow(/CORS_ORIGIN/);
  });

  it("uses an explicit production origin list", () => {
    const env = realtimeEnvSchema.parse({
      ...base,
      NODE_ENV: "production",
      CORS_ORIGIN: "https://play.example.com, https://admin.example.com",
    });
    expect(realtimeCorsOrigins(env)).toEqual([
      "https://play.example.com",
      "https://admin.example.com",
    ]);
  });

  it("keeps the dev/test wildcard for local clients", () => {
    const env = realtimeEnvSchema.parse({ ...base, NODE_ENV: "test", CORS_ORIGIN: "*" });
    expect(realtimeCorsOrigins(env)).toBe("*");
  });
});

describe("realtime CORS allowlist", () => {
  it("parses a comma-separated origin list and rejects a production wildcard", () => {
    const cfg = parseOrigins(" https://app.example , http://localhost:5173 ", false);
    expect(cfg.origins).toEqual(["https://app.example", "http://localhost:5173"]);
    expect(() => parseOrigins("*", true)).toThrow(/production/);
    expect(() => parseOrigins("https://app.example,*", true)).toThrow(/production/);
  });

  it("echoes only exact allowlisted origins", () => {
    const cfg = parseOrigins("https://app.example,http://localhost:5173", false);
    expect(allowedOrigin("https://app.example", cfg)).toBe("https://app.example");
    expect(allowedOrigin("https://evil.example", cfg)).toBeNull();
    expect(allowedOrigin("https://app.example.evil", cfg)).toBeNull();
    expect(allowedOrigin(undefined, cfg)).toBeNull();
  });

  it("does not emit a wildcard ACAO header with credentials", async () => {
    const env: RealtimeEnv = realtimeEnvSchema.parse({
      NODE_ENV: "test",
      REDIS_URL: "redis://localhost:6379",
      JWT_ACCESS_SECRET: "test-access-secret-0123456789",
      SERVICE_TOKEN: "0123456789abcdef0123456789",
      GAME_URL: "http://localhost:3003",
      CORS_ORIGIN: "https://app.example,http://localhost:5173",
      LOG_LEVEL: "silent",
    });
    const svc = await buildRealtimeService({
      env,
      eventBus: new FakeBus().asBus(),
      sessionStore: { get: async () => null },
      useRedisAdapter: false,
    });
    try {
      const allowed = await svc.app.inject({ method: "GET", url: "/health", headers: { origin: "https://app.example" } });
      expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example");
      expect(allowed.headers["access-control-allow-credentials"]).toBe("true");

      for (const origin of ["https://evil.example", "https://app.example.evil"]) {
        const denied = await svc.app.inject({ method: "GET", url: "/health", headers: { origin } });
        expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
      }
    } finally {
      await svc.close();
    }
  });
});
