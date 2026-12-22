// @vitest-environment node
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
  bootstrapApiBase,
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

const signer = await (async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const publicKeyB64 = Buffer.from(spki).toString("base64");
  const sign = async (url: string): Promise<string> => {
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, new TextEncoder().encode(url)),
    );
    return JSON.stringify({ url, sig: Buffer.from(sig).toString("base64") });
  };
  return { publicKeyB64, sign };
})();

describe("published gateway bootstrap", () => {
  const pointerUrl = "https://gateway.example.test/gateway-url.json";

  function response(text: string, ok = true): Response {
    return { ok, text: async () => text } as Response;
  }

  it("refreshes an un-overridden release build from a signed pointer, without persisting it", async () => {
    const fetchMock = vi.fn(async () => response(await signer.sign("https://moved.example.test")));

    expect(await bootstrapApiBase(fetchMock, pointerUrl, signer.publicKeyB64)).toBe("https://moved.example.test");
    // A timestamp defeats a CDN-cached pointer (a restart right after a tunnel
    // rotation must not read yesterday's origin), while the path is unchanged.
    const requested = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(requested).toMatch(/^https:\/\/gateway\.example\.test\/gateway-url\.json\?ts=\d+$/);
    expect(fetchMock).toHaveBeenCalledWith(
      requested,
      expect.objectContaining({ cache: "no-store", credentials: "omit" }),
    );
    expect(getApiBase()).toBe("https://moved.example.test");
    expect(bridge.storageSet).not.toHaveBeenCalled();
  });

  it("refuses a well-formed pointer signed by another key", async () => {
    // Without this, anyone able to write the pointer file could redirect the
    // app's API origin -- and its bearer tokens -- to their own server.
    const other = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign"],
    );
    const url = "https://evil.example.test";
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, other.privateKey, new TextEncoder().encode(url)),
    );
    const fetchMock = vi.fn(async () => response(JSON.stringify({ url, sig: Buffer.from(sig).toString("base64") })));

    expect(await bootstrapApiBase(fetchMock, pointerUrl, signer.publicKeyB64)).toBe(initial);
    expect(getApiBase()).toBe(initial);
  });

  it("never overrides a gateway the player saved in Settings", async () => {
    bridge.storageGet.mockResolvedValue("https://manual.example.test");
    // Boot order in main.tsx: apply the saved value, then refresh the pointer.
    expect(await loadApiBase()).toBe("https://manual.example.test");
    const fetchMock = vi.fn(async () => response(await signer.sign("https://moved.example.test")));

    expect(await bootstrapApiBase(fetchMock, pointerUrl, signer.publicKeyB64)).toBe("https://manual.example.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiBase()).toBe("https://manual.example.test");
  });

  it("keeps the current gateway when the pointer fails or is malformed", async () => {
    const failed = vi.fn(async () => response("not found", false));
    expect(await bootstrapApiBase(failed, pointerUrl, signer.publicKeyB64)).toBe(initial);
    expect(getApiBase()).toBe(initial);

    const malformed = vi.fn(async () => response("<html>error</html>"));
    expect(await bootstrapApiBase(malformed, pointerUrl, signer.publicKeyB64)).toBe(initial);
    expect(getApiBase()).toBe(initial);

    // An unsigned plain URL (the old format) is no longer accepted.
    const unsigned = vi.fn(async () => response("https://moved.example.test"));
    expect(await bootstrapApiBase(unsigned, pointerUrl, signer.publicKeyB64)).toBe(initial);
    expect(getApiBase()).toBe(initial);
  });

  it("keeps a local debug gateway instead of switching to the public one", async () => {
    expect(setApiBase("http://10.0.2.2:8080")).toBe(true);
    const fetchMock = vi.fn(async () => response(await signer.sign("https://moved.example.test")));

    expect(await bootstrapApiBase(fetchMock, pointerUrl, signer.publicKeyB64)).toBe("http://10.0.2.2:8080");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never consults the pointer for a same-origin web build", async () => {
    // A web build has no VITE_API_URL: the bundle is served BY the gateway, and
    // remote content must not be able to redirect its API origin.
    vi.resetModules();
    const fresh = await import("../src/api/config.js");
    const fetchMock = vi.fn(async () => response(await signer.sign("https://moved.example.test")));

    expect(await fresh.bootstrapApiBase(fetchMock, pointerUrl, signer.publicKeyB64)).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
