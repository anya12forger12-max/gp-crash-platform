// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The session has to survive a reload.
 *
 * 06_FRONTEND.md:77 keeps auth "tokens (in memory + Capacitor Preferences)" and
 * :125 has the splash "check stored token → Home or Login". The pair lived only
 * in the Redux store, which is memory: a refresh dropped the session and bounced
 * a signed-in player to /login, so the splash's stored-token branch could never
 * be taken in the web app. On the web, Capacitor Preferences is localStorage
 * (06_FRONTEND.md:227).
 *
 * These tests pin that behaviour at the storage boundary: what is written on
 * sign-in, what is restored on boot, and what is removed on sign-out.
 */

const TOKENS_KEY = "gp.auth";
const user = { id: "u1", username: "alice", role: "player" };

beforeEach(() => {
  localStorage.clear();
  // a fresh module registry, so the store reads storage at import time
  vi.resetModules();
});

afterEach(() => {
  localStorage.clear();
});

describe("session token storage", () => {
  it("writes the token pair on sign-in", async () => {
    const { store, sessionEstablished } = await import("../src/app/store.js");

    store.dispatch(sessionEstablished({ user, accessToken: "access-1", refreshToken: "refresh-1" }));

    expect(JSON.parse(localStorage.getItem(TOKENS_KEY) ?? "null")).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
  });

  it("restores the token pair on boot, so the splash can check it", async () => {
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "access-2", refreshToken: "refresh-2" }));

    const { store } = await import("../src/app/store.js");

    // "idle", not "anonymous": the router shows the splash until the check
    // resolves, and the splash is the thing that decides Home vs Login
    expect(store.getState().session.status).toBe("idle");
    expect(store.getState().session.accessToken).toBe("access-2");
    expect(store.getState().session.refreshToken).toBe("refresh-2");
  });

  it("removes the stored pair on sign-out", async () => {
    const { store, sessionEstablished, sessionCleared } = await import("../src/app/store.js");

    store.dispatch(sessionEstablished({ user, accessToken: "access-3", refreshToken: "refresh-3" }));
    expect(localStorage.getItem(TOKENS_KEY)).not.toBeNull();

    store.dispatch(sessionCleared());
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
  });

  it("ignores a stored value that is not a token", async () => {
    // corrupt storage must not stop the app booting, and must not be mistaken
    // for a session
    localStorage.setItem(TOKENS_KEY, JSON.stringify({ accessToken: "" }));

    const { store } = await import("../src/app/store.js");

    expect(store.getState().session.accessToken).toBeNull();
  });

  it("ignores unreadable storage rather than throwing", async () => {
    localStorage.setItem(TOKENS_KEY, "{not json");

    const { store } = await import("../src/app/store.js");

    expect(store.getState().session.accessToken).toBeNull();
  });
});
