import { describe, expect, it } from "vitest";
import { clientIpFromRequest } from "@gp/config";
import { isTrustedProxyPeer, trustedProxySetFor } from "../src/trusted-proxies.js";

const CONFIG = "127.0.0.1,::1,::ffff:127.0.0.1,172.16.0.0/12";

describe("admin-risk trusted proxy peers", () => {
  it("trusts a bridge IP inside the CIDR for one hop", () => {
    expect(isTrustedProxyPeer(CONFIG, "172.18.0.4")).toBe(true);
    const trusted = trustedProxySetFor(CONFIG, "172.18.0.4");
    expect(
      clientIpFromRequest(
        { headers: { "x-real-ip": "198.51.100.10" }, socket: { remoteAddress: "172.18.0.4" } },
        trusted,
      ),
    ).toBe("198.51.100.10");
  });

  it("ignores spoofed headers from a direct caller", () => {
    const req = {
      headers: { "x-real-ip": "198.51.100.10", "x-forwarded-for": "198.51.100.10" },
      socket: { remoteAddress: "203.0.113.11" },
    };
    expect(
      clientIpFromRequest(req, trustedProxySetFor(CONFIG, req.socket.remoteAddress)),
    ).toBe("203.0.113.11");
  });

  it("rejects out-of-range and malformed CIDRs", () => {
    expect(isTrustedProxyPeer(CONFIG, "10.0.0.1")).toBe(false);
    expect(isTrustedProxyPeer("172.16.0.0/33", "172.16.0.1")).toBe(false);
  });
});
