// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The settings screen used to accept any `http://` gateway and to mutate the
 * in-memory base *before* awaiting Preferences. A rejected write therefore
 * left REST and the socket pointed at a gateway that had not been saved, and a
 * restart silently reverted the player to the old server.
 */
const bridge = vi.hoisted(() => ({
  storageGet: vi.fn(),
  storageSet: vi.fn(),
}));

vi.mock("../src/lib/native-bridge.js", () => ({
  storageGet: bridge.storageGet,
  storageSet: bridge.storageSet,
}));

import {
  API_BASE_KEY,
  getApiBase,
  httpGatewayAllowed,
  isGatewayOriginAllowed,
  loadApiBase,
  saveApiBase,
  setApiBase,
  validateApiBase,
} from "../src/api/config.js";

const initial = "https://gateway.example.test";

beforeEach(() => {
  vi.clearAllMocks();
  bridge.storageGet.mockResolvedValue(null);
  bridge.storageSet.mockResolvedValue(undefined);
  expect(setApiBase(initial)).toBe(true);
});

describe("gateway URL policy", () => {
  it("accepts an https origin", () => {
    expect(validateApiBase("https://gateway.example.test/")).toBe("https://gateway.example.test");
  });

  it("rejects a non-origin value rather than storing it", () => {
    for (const bad of ["", "not a url", "javascript:alert(1)", "ftp://gateway.example.test"]) {
      expect(validateApiBase(bad)).toBeNull();
    }
  });

  it("rejects a remote http origin in a release build", () => {
    // `allowHttp` is false in a signed release build; the only exception is
    // the local emulator/host addresses used by `apk:debug`.
    expect(isGatewayOriginAllowed("http://gateway.example.test:8080", false)).toBe(false);
    expect(isGatewayOriginAllowed("http://10.0.2.2:8080", false)).toBe(true);
    expect(isGatewayOriginAllowed("http://localhost:8080", false)).toBe(true);
    expect(isGatewayOriginAllowed("https://gateway.example.test", false)).toBe(true);
  });

  it("allows a LAN http gateway only in a dev build or with the explicit opt-in", () => {
    expect(isGatewayOriginAllowed("http://192.168.1.40:8080", true)).toBe(true);
    expect(httpGatewayAllowed()).toBe(true); // vitest runs in dev mode
  });
});

describe("saving a gateway", () => {
  it("writes storage before it changes REST and the socket", async () => {
    let memoryDuringWrite: string | null = null;
    bridge.storageSet.mockImplementationOnce(async () => {
      memoryDuringWrite = getApiBase();
    });

    expect(await saveApiBase("https://new.example.test")).toBe(true);
    expect(memoryDuringWrite).toBe(initial);
    expect(bridge.storageSet).toHaveBeenCalledWith(API_BASE_KEY, "https://new.example.test");
    expect(getApiBase()).toBe("https://new.example.test");
  });

  it("leaves the old gateway in memory when the write is rejected", async () => {
    bridge.storageSet.mockRejectedValueOnce(new Error("storage full"));

    await expect(saveApiBase("https://new.example.test")).rejects.toThrow("storage full");
    expect(getApiBase()).toBe(initial);
  });

  it("does not touch memory or storage for an invalid origin", async () => {
    expect(await saveApiBase("javascript:alert(1)")).toBe(false);
    expect(bridge.storageSet).not.toHaveBeenCalled();
    expect(getApiBase()).toBe(initial);
  });

  it("restores a saved origin at boot", async () => {
    bridge.storageGet.mockResolvedValueOnce("https://saved.example.test");
    expect(await loadApiBase()).toBe("https://saved.example.test");
    expect(getApiBase()).toBe("https://saved.example.test");
  });

  it("keeps the build-time default when storage is unavailable", async () => {
    bridge.storageGet.mockRejectedValueOnce(new Error("locked down"));
    expect(await loadApiBase()).toBe(initial);
    expect(getApiBase()).toBe(initial);
  });
});
