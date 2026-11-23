import { describe, it, expect } from "vitest";
import { realtimeCorsOrigins, realtimeEnvSchema } from "../src/env.js";

const base = {
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "0123456789abcdef0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
};

describe("realtime CORS origins", () => {
  it("refuses a wildcard in production", () => {
    const env = realtimeEnvSchema.parse({ ...base, NODE_ENV: "production" });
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
    const env = realtimeEnvSchema.parse({ ...base, NODE_ENV: "test" });
    expect(realtimeCorsOrigins(env)).toBe("*");
  });
});
