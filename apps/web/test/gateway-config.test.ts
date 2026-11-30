// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The free demo tunnel rotates its hostname. The APK follows it through exactly
 * one runtime discovery path: the public pointer read by `bootstrapApiBase()`.
 * A Gateway URL saved in Settings remains authoritative. The old endpoint
 * manifest mechanism must stay out of the build so it cannot overwrite a
 * pointer-discovered origin with a stale value.
 */

const stored = new Map<string, string>();

vi.mock("../src/lib/native-bridge.js", () => ({
  storageGet: async (key: string) => stored.get(key) ?? null,
  storageSet: async (key: string, value: string) => {
    stored.set(key, value);
  },
}));

const pointerResponse = (text: string, ok = true): Response =>
  ({ ok, status: ok ? 200 : 503, text: async () => text }) as Response;

beforeEach(() => {
  stored.clear();
  vi.resetModules();
});

describe("single gateway discovery path", () => {
  it("does not expose the removed manifest helpers", async () => {
    const config = await import("../src/api/config.js");
    expect("parseGatewayManifest" in config).toBe(false);
    expect("fetchGatewayManifest" in config).toBe(false);
    expect("gatewayIsHealthy" in config).toBe(false);
  });

  it("applies only a saved Settings value at load time", async () => {
    stored.set("gp.api.baseUrl", "https://manual.example");
    const fetchImpl = vi.fn(async () => {
      throw new Error("loadApiBase must not discover an origin");
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchImpl);

    const { loadApiBase, getApiBase } = await import("../src/api/config.js");
    expect(await loadApiBase()).toBe("https://manual.example");
    expect(getApiBase()).toBe("https://manual.example");
    expect(fetchImpl).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("reads the pointer and keeps it in memory only", async () => {
    const config = await import("../src/api/config.js");
    // Simulate the build-time default (no saved override): the real boot calls
    // loadApiBase() first, then bootstrapApiBase().
    config.setApiBase("https://build.example");
    const fetchImpl = vi.fn(async () => pointerResponse("https://fresh.app.lhr.life\n")) as typeof fetch;

    expect(await config.bootstrapApiBase(fetchImpl, "https://stable.example/gateway-url.txt")).toBe(
      "https://fresh.app.lhr.life",
    );
    expect(config.getApiBase()).toBe("https://fresh.app.lhr.life");
    expect(stored.has("gp.api.baseUrl")).toBe(false);
  });

  it("lets a Settings value win and never overwrites it", async () => {
    stored.set("gp.api.baseUrl", "https://manual.example");
    const fetchImpl = vi.fn(async () => {
      throw new Error("the pointer must not be consulted when Settings has a value");
    }) as unknown as typeof fetch;

    const config = await import("../src/api/config.js");
    // main.tsx applies the saved override before bootstrapping discovery.
    expect(await config.loadApiBase()).toBe("https://manual.example");
    expect(await config.bootstrapApiBase(fetchImpl, "https://stable.example/gateway-url.txt")).toBe(
      "https://manual.example",
    );
    expect(config.getApiBase()).toBe("https://manual.example");
    expect(stored.get("gp.api.baseUrl")).toBe("https://manual.example");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("ignores pointer bodies that are not exactly one URL", async () => {
    const config = await import("../src/api/config.js");
    config.setApiBase("https://build.example");
    const bad = vi.fn(async () => pointerResponse("https://a.example\nhttps://b.example")) as typeof fetch;
    expect(await config.bootstrapApiBase(bad, "https://stable.example/gateway-url.txt")).toBe(
      "https://build.example",
    );
    expect(config.getApiBase()).toBe("https://build.example");
  });
});
