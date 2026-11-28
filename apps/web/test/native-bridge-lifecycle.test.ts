// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Capacitor } from "@capacitor/core";

/**
 * The web branch of onAppResume registered an anonymous visibilitychange
 * listener and then tried to remove a different function, so every mount leaked
 * one and kept calling into an unmounted component. The native branch captured
 * the removal handle only after an async import, so a dispose before that
 * resolved left a live listener attached forever.
 */
const cap = vi.hoisted(() => ({
  appListener: vi.fn(),
  networkListener: vi.fn(),
}));

vi.mock("@capacitor/app", () => ({
  App: { addListener: cap.appListener, getInfo: vi.fn() },
}));
vi.mock("@capacitor/network", () => ({
  Network: { addListener: cap.networkListener, getStatus: vi.fn() },
}));

import { onAppResume, onNetworkChange } from "../src/lib/native-bridge.js";

beforeEach(() => {
  vi.restoreAllMocks();
  cap.appListener.mockReset();
  cap.networkListener.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("web lifecycle listeners", () => {
  it("removes the very visibilitychange listener it added", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const cb = vi.fn();
    const dispose = onAppResume(cb);

    document.dispatchEvent(new Event("visibilitychange"));
    expect(cb).toHaveBeenCalledTimes(1);

    dispose();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("does not call a disposed network callback", () => {
    const cb = vi.fn();
    const dispose = onNetworkChange(cb);

    window.dispatchEvent(new Event("online"));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ connected: expect.any(Boolean) });

    dispose();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("offline"));
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

describe("native lifecycle listeners disposed before the plugin resolves", () => {
  beforeEach(() => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  });

  it("removes the resume handle once it finally arrives", async () => {
    const remove = vi.fn();
    let resolveHandle!: (h: { remove: () => void }) => void;
    cap.appListener.mockImplementation(() => new Promise((r) => { resolveHandle = r; }));
    const cb = vi.fn();

    const dispose = onAppResume(cb);
    // the dynamic import resolves on a microtask; dispose while its listener
    // promise is still pending, which is the race that used to leak it
    await vi.waitFor(() => expect(cap.appListener).toHaveBeenCalled());
    dispose();
    resolveHandle({ remove });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));

    expect(cap.appListener).toHaveBeenCalledWith("resume", expect.any(Function));
    expect(cb).not.toHaveBeenCalled();
  });

  it("removes the network handle once it finally arrives", async () => {
    const remove = vi.fn();
    let resolveHandle!: (h: { remove: () => void }) => void;
    cap.networkListener.mockImplementation(() => new Promise((r) => { resolveHandle = r; }));
    const cb = vi.fn();

    const dispose = onNetworkChange(cb);
    await vi.waitFor(() => expect(cap.networkListener).toHaveBeenCalled());
    dispose();
    resolveHandle({ remove });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));

    expect(cap.networkListener).toHaveBeenCalledWith("networkStatusChange", expect.any(Function));
    expect(cb).not.toHaveBeenCalled();
  });
});
