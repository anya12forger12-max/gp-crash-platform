// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  demoTunnelAllowedHosts,
  demoTunnelProxyHeaders,
  demoHostGuardMiddleware,
  demoHostGuardUpgrade,
  installDemoHostUpgradeGuard,
  requestHostAllowed,
  type UpgradeServer,
} from "../vite.config";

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

  it("wires a serve-only host guard plugin into the Vite config", async () => {
    vi.resetModules();
    const { default: config } = await import("../vite.config");
    const plugins = config.plugins as Array<{ name?: string; apply?: string } | false | null | undefined>;
    const guard = plugins.find((p) => p && typeof p === "object" && p.name === "gp-demo-host-guard");
    expect(guard).toMatchObject({ name: "gp-demo-host-guard", apply: "serve" });
  });
});

describe("runtime Host enforcement on the pinned Vite", () => {
  it("accepts local dev and the exact tunnel host, including an explicit port", () => {
    const hosts = ["demo.app.lhr.life"];
    expect(requestHostAllowed("localhost:5173", hosts)).toBe(true);
    expect(requestHostAllowed("127.0.0.1:5173", hosts)).toBe(true);
    expect(requestHostAllowed("[::1]:5173", hosts)).toBe(true);
    expect(requestHostAllowed("DEMO.APP.LHR.LIFE:443", hosts)).toBe(true);
  });

  it("rejects foreign hosts, suffixes and rebinding attempts", () => {
    const hosts = ["demo.app.lhr.life"];
    for (const host of [
      "evil.example",
      "evil.app.lhr.life",
      "demo.app.lhr.life.evil.example",
      "demo.app.lhr.life.",
      "",
      undefined,
    ]) {
      expect(requestHostAllowed(host, hosts)).toBe(false);
    }
    // With no tunnel configured, only local development is allowed.
    expect(requestHostAllowed("evil.example", undefined)).toBe(false);
    expect(requestHostAllowed("localhost", undefined)).toBe(true);
  });

  it("blocks a foreign HTTP request before it reaches Vite's CORS/proxy stack", () => {
    const middleware = demoHostGuardMiddleware(["demo.app.lhr.life"]);
    const denied = { statusCode: 200, headers: {} as Record<string, string>, body: "", next: false };
    const res = {
      set statusCode(v: number) { denied.statusCode = v; },
      get statusCode() { return denied.statusCode; },
      setHeader: (k: string, v: string) => { denied.headers[k] = v; },
      end: (body?: string) => { denied.body = body ?? ""; },
    };
    middleware({ headers: { host: "evil.example" } }, res, () => { denied.next = true; });
    expect(denied.statusCode).toBe(403);
    expect(denied.next).toBe(false);
    expect(denied.body).toMatch(/unexpected Host/);

    let called = false;
    middleware({ headers: { host: "demo.app.lhr.life" } }, res, () => { called = true; });
    expect(called).toBe(true);
  });

  it("destroys foreign WebSocket upgrades before HMR or /ws can accept them", () => {
    const guard = demoHostGuardUpgrade(["demo.app.lhr.life"]);
    const socket = { writes: [] as string[], destroyed: false, write(v: string) { this.writes.push(v); }, destroy() { this.destroyed = true; } };
    expect(guard({ headers: { host: "evil.example" } }, socket)).toBe(true);
    expect(socket.destroyed).toBe(true);
    expect(socket.writes[0]).toMatch(/^HTTP\/1\.1 403/);

    const good = { writes: [] as string[], destroyed: false, write(v: string) { this.writes.push(v); }, destroy() { this.destroyed = true; } };
    expect(guard({ headers: { host: "demo.app.lhr.life" } }, good)).toBe(false);
    expect(good.destroyed).toBe(false);
    expect(good.writes).toHaveLength(0);
  });

  it("blocks upgrade listeners added after the guard, including Vite's /ws proxy", () => {
    const server = new EventEmitter() as EventEmitter & UpgradeServer;
    installDemoHostUpgradeGuard(server, ["demo.app.lhr.life"]);

    // Vite registers its proxy upgrade listener after configureServer hooks.
    const forwarded: string[] = [];
    server.on("upgrade", (req: { headers?: { host?: string } }) => {
      forwarded.push(String(req.headers?.host));
    });

    const denied = { writes: [] as string[], destroyed: false, write(v: string) { this.writes.push(v); }, destroy() { this.destroyed = true; } };
    expect(server.emit("upgrade", { headers: { host: "evil.example" } }, denied, Buffer.alloc(0))).toBe(false);
    expect(forwarded).toEqual([]);
    expect(denied.destroyed).toBe(true);
    expect(denied.writes[0]).toMatch(/^HTTP\/1\.1 403/);

    const allowed = { writes: [] as string[], destroyed: false, write(v: string) { this.writes.push(v); }, destroy() { this.destroyed = true; } };
    expect(server.emit("upgrade", { headers: { host: "demo.app.lhr.life" } }, allowed, Buffer.alloc(0))).toBe(true);
    expect(forwarded).toEqual(["demo.app.lhr.life"]);
    expect(allowed.destroyed).toBe(false);
  });
});
