import { describe, expect, it } from "vitest";
import { baseEnvSchema, loadEnv } from "../src/index";

const base = {
  SERVICE_TOKEN: "x".repeat(16),
  JWT_ACCESS_SECRET: "a".repeat(20),
  JWT_REFRESH_SECRET: "b".repeat(20),
};

describe("loadEnv", () => {
  it("parses with defaults", () => {
    const env = loadEnv(baseEnvSchema, { ...base });
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe("development");
  });

  it("coerces numbers", () => {
    const env = loadEnv(baseEnvSchema, { ...base, PORT: "8080" });
    expect(env.PORT).toBe(8080);
  });

  it("throws on invalid CORS_ORIGIN type", () => {
    expect(() => loadEnv(baseEnvSchema, { ...base, CORS_ORIGIN: 5 })).toThrow(/Invalid environment/);
  });

  it("throws when a required secret is missing", () => {
    const { SERVICE_TOKEN: _omitted, ...rest } = base;
    void _omitted;
    expect(() => loadEnv(baseEnvSchema, rest)).toThrow(/SERVICE_TOKEN/);
  });
});