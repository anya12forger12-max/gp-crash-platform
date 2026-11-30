// @vitest-environment jsdom
import { Capacitor } from "@capacitor/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cap = vi.hoisted(() => ({
  getInfo: vi.fn(),
  deviceInfo: vi.fn(),
  exitApp: vi.fn(),
}));

vi.mock("@capacitor/app", () => ({
  App: { addListener: vi.fn(), getInfo: cap.getInfo, exitApp: cap.exitApp },
}));
vi.mock("@capacitor/device", () => ({
  Device: { getInfo: cap.deviceInfo, getId: vi.fn() },
}));

import { decideNativeBack } from "../src/lib/native-back.js";
import { nativeIntegritySignal, onNetworkChange, openBrowser, safeExternalUrl } from "../src/lib/native-bridge.js";

beforeEach(() => {
  vi.clearAllMocks();
  cap.getInfo.mockResolvedValue({ name: "Aviator", version: "1.0.0", build: "release" });
  cap.deviceInfo.mockResolvedValue({ isVirtual: false });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("external links never open an in-app browser", () => {
  it("accepts only absolute HTTPS URLs", () => {
    expect(safeExternalUrl("https://play.google.com/store/apps/details?id=com.gp.crash")).toMatch(/^https:\/\//);
    expect(safeExternalUrl("http://example.com")).toBeNull();
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeExternalUrl("/relative/path")).toBeNull();
  });

  it("opens an allowed URL in the system browser on native", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await openBrowser("https://example.com/help");
    expect(open).toHaveBeenCalledWith("https://example.com/help", "_system");
  });

  it("refuses to open a rejected URL on either platform", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await expect(openBrowser("javascript:alert(1)")).rejects.toThrow(/HTTPS/);
    expect(open).not.toHaveBeenCalled();
  });
});

describe("web connectivity fallback", () => {
  it("derives connectivity from the event, not navigator.onLine", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
    const seen: boolean[] = [];
    const stop = onNetworkChange((status) => seen.push(status.connected));
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    stop();
    expect(seen).toEqual([false, true]);
  });
});

describe("advisory native device signals", () => {
  it("reports emulator and debug-build hints from the existing plugins", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    cap.deviceInfo.mockResolvedValue({ isVirtual: true });
    cap.getInfo.mockResolvedValue({ name: "Aviator", version: "1.0.0", build: "debug" });
    await expect(nativeIntegritySignal()).resolves.toEqual({
      available: true, emulator: true, debuggableBuild: true,
    });
  });

  it("is explicitly unavailable on the web instead of claiming a check", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
    await expect(nativeIntegritySignal()).resolves.toEqual({
      available: false, emulator: false, debuggableBuild: false,
    });
  });
});

describe("hardware back policy", () => {
  const base = {
    pathname: "/lobby",
    hasDialog: false,
    drawerOpen: false,
    notificationsOpen: false,
    rulesOpen: false,
    lastBackAt: 0,
    now: 10_000,
  };

  it("closes a dialog before touching navigation", () => {
    expect(decideNativeBack({ ...base, hasDialog: true, drawerOpen: true })).toEqual({ kind: "closeDialog" });
  });

  it("closes an overlay before navigating back", () => {
    expect(decideNativeBack({ ...base, notificationsOpen: true })).toEqual({ kind: "closeOverlay" });
  });

  it("navigates back from an inner screen", () => {
    expect(decideNativeBack({ ...base, pathname: "/fairness" })).toEqual({ kind: "navigateBack" });
  });

  it("only exits the lobby after a second press", () => {
    expect(decideNativeBack(base)).toEqual({ kind: "warn" });
    expect(decideNativeBack({ ...base, lastBackAt: 9_000 })).toEqual({ kind: "exit" });
    expect(decideNativeBack({ ...base, lastBackAt: 5_000 })).toEqual({ kind: "warn" });
  });
});
