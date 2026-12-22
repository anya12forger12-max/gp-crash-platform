import { describe, it, expect } from "vitest";
import { canonicalClientIp, isTrustedProxyAddress, parseTrustedProxies } from "../src/client-ip.js";

describe("canonical client IP", () => {
  it("trusts loopback and private proxies by default", () => {
    expect(isTrustedProxyAddress("127.0.0.1")).toBe(true);
    expect(isTrustedProxyAddress("::1")).toBe(true);
    expect(isTrustedProxyAddress("172.18.0.3")).toBe(true);
    expect(isTrustedProxyAddress("8.8.8.8")).toBe(false);
  });

  it("normalises IPv4-mapped IPv6 addresses", () => {
    expect(isTrustedProxyAddress("::ffff:127.0.0.1")).toBe(true);
    expect(canonicalClientIp({ "x-forwarded-for": "203.0.113.7" }, "::ffff:127.0.0.1")).toBe("203.0.113.7");
  });

  it("uses the edge-set forwarded address only from a trusted peer", () => {
    const headers = { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "203.0.113.7" };
    expect(canonicalClientIp(headers, "10.0.0.1")).toBe("203.0.113.7");
    expect(canonicalClientIp(headers, "198.51.100.9")).toBe("198.51.100.9");
  });

  it("ignores malformed forwarding headers", () => {
    expect(canonicalClientIp({ "x-forwarded-for": "not-an-ip" }, "10.0.0.1")).toBe("10.0.0.1");
  });

  it("honours explicit proxy configuration", () => {
    const trusted = parseTrustedProxies("10.1.2.0/24, 2001:db8::1");
    expect(isTrustedProxyAddress("10.1.2.9", trusted)).toBe(true);
    expect(isTrustedProxyAddress("10.1.3.9", trusted)).toBe(false);
    expect(isTrustedProxyAddress("2001:db8::1", trusted)).toBe(true);
  });
});
