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
});

describe("responsible-gaming route classification", () => {
  /**
   * The player-facing control surface is served under /v1/player/*. The
   * allow-list used to name /v1/rg/* instead -- paths no service serves -- so the
   * routes a blocked player needs to read were classified against nothing.
   */
  it("treats the real player control-state routes as control, not read", () => {
    // `control` is evaluated before an exclusion in the RG service; a plain
    // `read` is refused for an excluded account, so a blocked player could not
    // reach the screen that explains the block.
    for (const path of [
      "/v1/player/limits", "/v1/player/exclusions", "/v1/player/attestation",
      "/v1/player/age-verification",
    ]) {
      expect(classify("GET", path)).toBe("control");
    }
  });

  it("still classifies wagering and money movement as more than a read", () => {
    expect(classify("POST", "/v1/games/instant/slot/bets")).toBe("play");
    expect(classify("POST", "/v1/payments/deposits")).toBe("deposit");
    expect(classify("POST", "/v1/payments/withdrawals")).toBe("withdraw");
  });
});
