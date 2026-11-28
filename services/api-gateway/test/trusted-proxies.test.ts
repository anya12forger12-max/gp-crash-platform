import { describe, expect, it } from "vitest";
import { isTrustedProxyPeer, trustedProxySetFor } from "../src/trusted-proxies.js";
import { upgradeClientIp, type UpgradeRequestLike } from "../src/ws-proxy.js";

const CONFIG = "127.0.0.1,::1,::ffff:127.0.0.1,172.16.0.0/12";

function upgrade(remoteAddress: string, headers: Record<string, string> = {}): UpgradeRequestLike {
  return { url: "/ws?token=jwt", headers, socket: { remoteAddress } };
}

describe("CIDR-aware trusted proxy peers", () => {
  it("matches a Docker bridge address inside the configured CIDR", () => {
    expect(isTrustedProxyPeer(CONFIG, "172.19.0.5")).toBe(true);
    expect(trustedProxySetFor(CONFIG, "172.19.0.5").has("172.19.0.5")).toBe(true);
  });

  it("does not match an address outside the CIDR or a malformed entry", () => {
    expect(isTrustedProxyPeer(CONFIG, "10.1.2.3")).toBe(false);
    expect(isTrustedProxyPeer("172.16.0.0/99", "172.16.0.2")).toBe(false);
    expect(isTrustedProxyPeer("garbage/12", "172.16.0.2")).toBe(false);
  });

  it("still accepts exact IPv4 and IPv4-mapped loopback literals", () => {
    expect(isTrustedProxyPeer(CONFIG, "::ffff:127.0.0.1")).toBe(true);
    expect(isTrustedProxyPeer(CONFIG, "127.0.0.1")).toBe(true);
  });

  it("uses the proxy-supplied client IP only from a trusted peer", () => {
    expect(upgradeClientIp(upgrade("172.20.1.7", { "x-real-ip": "198.51.100.9" }), CONFIG)).toBe("198.51.100.9");
    expect(upgradeClientIp(upgrade("172.20.1.7", { "x-forwarded-for": "1.2.3.4, 198.51.100.9" }), CONFIG)).toBe("198.51.100.9");
  });

  it("ignores forged forwarding headers from a direct caller outside the CIDR", () => {
    const req = upgrade("203.0.113.7", {
      "x-real-ip": "198.51.100.9",
      "x-forwarded-for": "198.51.100.9",
    });
    expect(upgradeClientIp(req, CONFIG)).toBe("203.0.113.7");
  });

  it("fails closed when no proxy is configured", () => {
    expect(isTrustedProxyPeer(undefined, "172.19.0.5")).toBe(false);
    expect(upgradeClientIp(upgrade("172.19.0.5", { "x-real-ip": "198.51.100.9" }), "")).toBe("172.19.0.5");
  });
});
