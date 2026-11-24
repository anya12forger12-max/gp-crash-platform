// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Token storage has two very different contracts:
 *
 *  - Native (APK): the pair is kept in Capacitor Preferences and rehydrated
 *    asynchronously by the splash, because the Keychain/Keystore-backed store
 *    is the one place a session may survive a cold start.
 *  - Browser: `localStorage`/`sessionStorage` are readable by any script on the
 *    origin. A 15-minute access token and a 30-day refresh token must never be
 *    written there; both live only in Redux memory and vanish on reload.
 *
 * These tests pin both halves, including removal of the legacy WebView copy.
 */

const TOKENS_KEY = "gp.auth";
const user = { id: "u1", username: "alice", role: "player" };

const bridge = vi.hoisted(() => ({
  isNative: vi.fn(() => false),
  storageGet: vi.fn(async (_key: string) => null as string | null),
  storageSet: vi.fn(async (_key: string, _value: string) => undefined),
  storageRemove: vi.fn(async (_key: string) => undefined),
}));

vi.mock("../src/lib/native-bridge.js", () => bridge);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  bridge.isNative.mockReturnValue(false);
  bridge.storageGet.mockResolvedValue(null);
  // a fresh module registry, so the store reads storage at import time
  vi.resetModules();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("browser token storage", () => {
  it("keeps the token pair in memory only on sign-in", async () => {
    const { store, sessionEstablished } = await import("../src/app/store.js");

    store.dispatch(sessionEstablished({ user, accessToken: "access-1", refreshToken: "refresh-1" }));

    const session = store.getState().session;
    expect(session.status).toBe("authenticated");
    expect(session.accessToken).toBe("access-1");
    expect(session.refreshToken).toBe("refresh-1");
    // the 30-day refresh token is never persisted on the web
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
    expect(sessionStorage.getItem(TOKENS_KEY)).toBeNull();
    expect(bridge.storageSet).not.toHaveBeenCalled();
  });

  it("ignores and deletes a legacy pair found in localStorage on boot", async () => {
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "access-2", refreshToken: "refresh-2" }));
    sessionStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "old", refreshToken: "old" }));

    const { store, hydrateStoredTokens } = await import("../src/app/store.js");

    // "idle", not "anonymous": the router shows the splash until the check
    // resolves, and the splash is the thing that decides Home vs Login
    expect(store.getState().session.status).toBe("idle");
    expect(store.getState().session.accessToken).toBeNull();
    expect(store.getState().session.refreshToken).toBeNull();
    expect(await hydrateStoredTokens()).toBeNull();
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
    expect(sessionStorage.getItem(TOKENS_KEY)).toBeNull();
  });

  it("clears memory and any legacy copy on sign-out", async () => {
    const { store, sessionEstablished, sessionCleared } = await import("../src/app/store.js");

    store.dispatch(sessionEstablished({ user, accessToken: "access-3", refreshToken: "refresh-3" }));
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "old", refreshToken: "old" }));

    store.dispatch(sessionCleared());

    expect(store.getState().session.accessToken).toBeNull();
    expect(store.getState().session.refreshToken).toBeNull();
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
    expect(bridge.storageRemove).not.toHaveBeenCalled();
  });

  it("ignores corrupt legacy storage rather than throwing", async () => {
    localStorage.setItem(TOKENS_KEY, "{not json");

    const { store } = await import("../src/app/store.js");

    expect(store.getState().session.accessToken).toBeNull();
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
  });
});

describe("native token storage", () => {
  it("rehydrates the pair from Capacitor Preferences for the splash", async () => {
    bridge.isNative.mockReturnValue(true);
    bridge.storageGet.mockResolvedValue(
      JSON.stringify({ accessToken: "native-access", refreshToken: "native-refresh" }),
    );
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "stale", refreshToken: "stale" }));

    const { store, hydrateStoredTokens } = await import("../src/app/store.js");
    expect(store.getState().session.accessToken).toBeNull(); // Preferences read is async

    const tokens = await hydrateStoredTokens();
    expect(tokens).toEqual({ accessToken: "native-access", refreshToken: "native-refresh" });
    expect(bridge.storageGet).toHaveBeenCalledWith(TOKENS_KEY);
    // the upgrade path must not leave a WebView localStorage copy behind
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
  });

  it("writes and clears the pair through Preferences", async () => {
    bridge.isNative.mockReturnValue(true);
    const { store, sessionEstablished, sessionCleared } = await import("../src/app/store.js");

    store.dispatch(sessionEstablished({ user, accessToken: "n-access", refreshToken: "n-refresh" }));
    expect(bridge.storageSet).toHaveBeenCalledWith(
      TOKENS_KEY,
      JSON.stringify({ accessToken: "n-access", refreshToken: "n-refresh" }),
    );

    store.dispatch(sessionCleared());
    expect(bridge.storageRemove).toHaveBeenCalledWith(TOKENS_KEY);
  });
});
