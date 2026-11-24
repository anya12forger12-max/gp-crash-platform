import { describe, expect, it } from "vitest";
import {
  baseEnvSchema,
  classify,
  clientIpFromRequest,
  loadEnv,
  normalizeIp,
  parseTrustedProxies,
  rgDecisionCacheKey,
  rgGatewayCacheKey,
  rgGatewayCachePattern,
} from "../src/index";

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
    expect(classify("POST", "/v1/referral/claim")).toBe("play");
    expect(classify("POST", "/v1/vip/rakeback/claim")).toBe("play");
    expect(classify("POST", "/v1/promotions/summer/claim")).toBe("play");
  });
});

describe("trusted proxy address resolution", () => {
  const trusted = parseTrustedProxies("127.0.0.1, ::1");

  it("matches the IPv4-mapped loopback form Node reports", () => {
    expect(normalizeIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(trusted.has(normalizeIp("::ffff:127.0.0.1"))).toBe(true);
  });

  it("ignores forwarding headers from a client peer", () => {
    expect(
      clientIpFromRequest(
        { headers: { "x-real-ip": "198.51.100.9", "x-forwarded-for": "198.51.100.9" }, socket: { remoteAddress: "203.0.113.7" } },
        trusted,
      ),
    ).toBe("203.0.113.7");
  });

  it("uses the proxy's overwritten real-ip, then its rightmost forwarded hop", () => {
    expect(
      clientIpFromRequest({ headers: { "x-real-ip": "203.0.113.7" }, socket: { remoteAddress: "127.0.0.1" } }, trusted),
    ).toBe("203.0.113.7");
    expect(
      clientIpFromRequest(
        { headers: { "x-forwarded-for": "198.51.100.9, 203.0.113.7" }, socket: { remoteAddress: "::1" } },
        trusted,
      ),
    ).toBe("203.0.113.7");
  });
});

describe("responsible-gaming cache keys", () => {
  /** The invalidation side and the gateway read side must agree byte for byte. */
  it("builds the action/amount-scoped gateway key shared with the RG service", () => {
    const user = "11111111-1111-4111-8111-111111111111";
    expect(rgGatewayCacheKey(user, "read")).toBe(`rg:gw:${user}:read`);
    expect(rgGatewayCacheKey(user, "play")).toBe(`rg:gw:${user}:play`);
    expect(rgGatewayCacheKey(user, "deposit", "50.00000000")).toBe(`rg:gw:${user}:deposit:50.00000000`);
    expect(rgGatewayCacheKey(user, "deposit")).toBe(`rg:gw:${user}:deposit:none`);
    expect(rgDecisionCacheKey(user)).toBe(`rg:decision:${user}`);
    expect(rgGatewayCachePattern(user)).toBe(`rg:gw:${user}:*`);
  });
});
