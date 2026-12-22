import { describe, expect, it } from "vitest";

import { realtimeCorsOrigins, realtimeEnvSchema } from "../src/env.js";

const baseEnv = {
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
};

describe("realtime CORS configuration", () => {
  it("defaults to the SPA origin, never a wildcard", () => {
    expect(realtimeEnvSchema.parse(baseEnv).CORS_ORIGIN).toBe("http://localhost:5173");
  });

  it("rejects a wildcard because realtime CORS uses credentials", () => {
    expect(() => realtimeEnvSchema.parse({ ...baseEnv, CORS_ORIGIN: "*" })).toThrow(
      /CORS_ORIGIN must not contain \*/,
    );
    expect(() =>
      realtimeEnvSchema.parse({
        ...baseEnv,
        CORS_ORIGIN: "http://localhost:5173,*",
      }),
    ).toThrow(/CORS_ORIGIN must not contain \*/);
  });

  it("parses a comma-separated allowlist", () => {
    expect(realtimeCorsOrigins(" http://a.test , http://b.test , ")).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
  });
});
