// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The free demo tunnel rotates its hostname. The APK must be able to follow
 * that rotation without a rebuild, while an operator-entered Gateway URL in
 * Settings stays authoritative. These tests pin the discovery contract at the
 * config boundary: strict manifest validation, a health gate, and precedence.
 */

const stored = new Map<string, string>();

vi.mock("../src/lib/native-bridge.js", () => ({
  storageGet: async (key: string) => stored.get(key) ?? null,
  storageSet: async (key: string, value: string) => {
    stored.set(key, value);
  },
}));

const response = (body: unknown, ok = true): Response =>
  ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response;

beforeEach(() => {
  stored.clear();
  vi.resetModules();
});

describe("gateway manifest parsing", () => {
  it("accepts a bare HTTPS origin only", async () => {
    const { parseGatewayManifest } = await import("../src/api/config.js");
    expect(parseGatewayManifest({ version: 1, apiBase: "https://abc123.app.lhr.life/" })).toBe(
      "https://abc123.app.lhr.life",
    );
    expect(parseGatewayManifest({ version: 1, apiBase: "http://abc123.app.lhr.life" })).toBeNull();
    expect(parseGatewayManifest({ version: 1, apiBase: "https://x/y" })).toBeNull();
    expect(parseGatewayManifest({ version: 2, apiBase: "https://x" })).toBeNull();
    expect(parseGatewayManifest({ version: 1 })).toBeNull();
  });
});

describe("runtime gateway discovery", () => {
  it("uses a healthy manifest origin", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/manifest.json")) {
        return response({ version: 1, apiBase: "https://fresh.app.lhr.life" });
      }
      if (url === "https://fresh.app.lhr.life/v1/health") return response({ ok: true });
      return response({}, false);
    }) as unknown as typeof fetch;

    const { fetchGatewayManifest, gatewayIsHealthy } = await import("../src/api/config.js");
    const base = await fetchGatewayManifest("https://stable.example/manifest.json", fetchImpl);
    expect(base).toBe("https://fresh.app.lhr.life");
    expect(await gatewayIsHealthy(base!, fetchImpl)).toBe(true);
  });

  it("ignores a manifest whose endpoint is unhealthy", async () => {
    const { loadApiBase, getApiBase } = await import("../src/api/config.js");
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/manifest.json")) {
        return response({ version: 1, apiBase: "https://down.app.lhr.life" });
      }
      return response({}, false);
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchImpl);

    expect(await loadApiBase("https://stable.example/manifest.json")).toBe("");
    expect(getApiBase()).toBe("");
    vi.unstubAllGlobals();
  });

  it("lets a Settings value win and never overwrites it", async () => {
    stored.set("gp.api.baseUrl", "https://manual.example");
    const fetchImpl = vi.fn(async () => {
      throw new Error("manifest must not be consulted");
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchImpl);

    const { loadApiBase, getApiBase } = await import("../src/api/config.js");
    expect(await loadApiBase("https://stable.example/manifest.json")).toBe("https://manual.example");
    expect(getApiBase()).toBe("https://manual.example");
    expect(stored.get("gp.api.baseUrl")).toBe("https://manual.example");
    vi.unstubAllGlobals();
  });
});
