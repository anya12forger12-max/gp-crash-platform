import { describe, it, expect } from "vitest";
import { realtimeCorsOrigins, realtimeEnvSchema } from "../src/env.js";

const base = {
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "0123456789abcdef0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
};

describe("realtime CORS origins", () => {
  it("refuses a wildcard in every environment, including production", () => {
    for (const NODE_ENV of ["production", "test"] as const) {
      expect(() => realtimeEnvSchema.parse({ ...base, NODE_ENV, CORS_ORIGIN: "*" })).toThrow(
        /CORS_ORIGIN must not contain \*/,
      );
    }
  });

  it("uses an explicit production origin list", () => {
    const env = realtimeEnvSchema.parse({
      ...base,
      NODE_ENV: "production",
      CORS_ORIGIN: "https://play.example.com, https://admin.example.com",
    });
    expect(realtimeCorsOrigins(env.CORS_ORIGIN)).toEqual([
      "https://play.example.com",
      "https://admin.example.com",
    ]);
  });

  it("defaults local clients to the SPA origin, not a wildcard", () => {
    const env = realtimeEnvSchema.parse({ ...base, NODE_ENV: "test" });
    expect(env.CORS_ORIGIN).toBe("http://localhost:5173");
    expect(realtimeCorsOrigins(env.CORS_ORIGIN)).toEqual(["http://localhost:5173"]);
  });
});
