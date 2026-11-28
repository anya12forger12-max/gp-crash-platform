// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { demoTunnelAllowedHosts, demoTunnelProxyHeaders } from "../vite.config";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("demo tunnel dev-server config", () => {
  it("keeps Vite's default host protection when the tunnel is off", () => {
    vi.stubEnv("GP_DEMO_TUNNEL", "0");
    vi.stubEnv("GP_DEMO_TUNNEL_HOST", "ignored.app.lhr.life");
    expect(demoTunnelAllowedHosts()).toBeUndefined();
  });

  it("accepts only the concrete tunnel hostname", () => {
    vi.stubEnv("GP_DEMO_TUNNEL", "1");
    vi.stubEnv("GP_DEMO_TUNNEL_HOST", "https://Abc.App.LHR.life:443/");
    expect(demoTunnelAllowedHosts()).toEqual(["abc.app.lhr.life"]);
  });

  it.each(["", ".app.lhr.life", "*.app.lhr.life", "a.app.lhr.life,b.app.lhr.life", "evil host"])(
    "rejects an unsafe tunnel host %j",
    (host) => {
      vi.stubEnv("GP_DEMO_TUNNEL", "1");
      vi.stubEnv("GP_DEMO_TUNNEL_HOST", host);
      expect(() => demoTunnelAllowedHosts()).toThrow(/concrete hostname/);
    },
  );

  it("uses the exact host and strips client forwarding headers from both proxies", async () => {
    vi.stubEnv("GP_DEMO_TUNNEL", "1");
    vi.stubEnv("GP_DEMO_TUNNEL_HOST", "abc.app.lhr.life");
    vi.resetModules();
    const { default: config } = await import("../vite.config");
    const server = config.server as {
      allowedHosts?: string[] | true;
      proxy?: Record<string, { headers?: Record<string, string> }>;
    };

    expect(server.allowedHosts).toEqual(["abc.app.lhr.life"]);
    expect(server.proxy?.["/v1"]?.headers).toEqual({ ...demoTunnelProxyHeaders });
    expect(server.proxy?.["/ws"]?.headers).toEqual({ ...demoTunnelProxyHeaders });
    expect(demoTunnelProxyHeaders["x-real-ip"]).toBe("");
    expect(demoTunnelProxyHeaders["x-forwarded-for"]).toBe("");
  });
});
