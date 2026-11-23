import { describe, expect, it } from "vitest";
import { baseEnvSchema, classify, loadEnv } from "../src/index";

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

  it("allows reused development secrets so the local stack still boots", () => {
    expect(() => loadEnv(baseEnvSchema, { ...base, JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET })).not.toThrow();
  });

  it("refuses reused signing and service secrets in production", () => {
    expect(() => loadEnv(baseEnvSchema, {
      ...base,
      NODE_ENV: "production",
      JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET,
    })).toThrow(/JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET/);
    expect(() => loadEnv(baseEnvSchema, {
      ...base,
      NODE_ENV: "production",
      ADMIN_JWT_SECRET: base.SERVICE_TOKEN,
    })).toThrow(/ADMIN_JWT_SECRET must differ from SERVICE_TOKEN/);
  });
});

describe("responsible-gaming route classification", () => {
  /**
   * The player-facing control surface is served under /v1/player/*. The
   * allow-list used to name /v1/rg/* instead -- paths no service serves -- so the
   * routes a blocked player needs to read were classified against nothing.
   */
  it("treats the real player control-state routes as reads", () => {
    for (const path of ["/v1/player/limits", "/v1/player/exclusions", "/v1/player/attestation"]) {
      expect(classify("GET", path)).toBe("read");
    }
  });

  it("still classifies wagering and money movement as more than a read", () => {
    expect(classify("POST", "/v1/games/instant/slot/bets")).toBe("play");
    expect(classify("POST", "/v1/payments/deposits")).toBe("deposit");
    expect(classify("POST", "/v1/payments/withdrawals")).toBe("withdraw");
  });
});
