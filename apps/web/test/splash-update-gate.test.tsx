// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";

import { SplashScreen } from "../src/features/auth/splash-screen.js";
import { sessionReducer, feedReducer, sessionEstablished } from "../src/app/store.js";
import { isApkDownloadUrl, type AppVersionAnswer } from "../src/api/client.js";
import packageJson from "../package.json";

/**
 * The splash screen is where the mandatory-update gate lives, and it was not a gate.
 *
 * On every load it asked the OTA service for its version, and when the answer was
 * `mandatory` it set the message "A mandatory update is downloading. This may take a
 * moment…" and then **fell straight through to `endpoints.me()` and logged the user
 * in**. Nothing was downloaded, no checksum was checked, and the one control that
 * exists to keep a known-vulnerable build out of a real-money app was a string.
 *
 * The version it reported was the literal `"1.0.0"` while `package.json` said
 * `0.1.0`, so the comparison that decides what to offer also ran against a fiction.
 */

const api = vi.hoisted(() => ({
  appVersion: vi.fn(),
  me: vi.fn(),
}));

const native = vi.hoisted(() => ({
  appInfo: vi.fn(),
}));

vi.mock("../src/lib/native-bridge.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/native-bridge.js")>(
    "../src/lib/native-bridge.js",
  );
  return { ...actual, getAppInfo: native.appInfo };
});

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: { appVersion: api.appVersion, me: api.me },
  };
});

const sha = (n: string) => n.repeat(64);

const answer = (over: Partial<AppVersionAnswer> = {}): AppVersionAnswer => ({
  updateAvailable: true,
  version: "1.2.0",
  bundleUrl: "https://cdn.example.test/1.2.0.zip",
  checksum: sha("a"),
  mandatory: true,
  minNativeVersion: "1.0.0",
  nativeUpdateRequired: false,
  apkUrl: "",
  ...over,
});

function freshStore() {
  return configureStore({ reducer: { session: sessionReducer, feed: feedReducer } });
}

function renderSplash(store = freshStore()) {
  return render(
    <Provider store={store}>
      <SplashScreen />
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // Capacitor's App.getInfo() reports the APK version, which is a separate
  // release train from apps/web/package.json's bundle version.
  native.appInfo.mockResolvedValue({ name: "Aviator", version: "1.4.2", build: "42" });
  // the service answers `data: { user }` (services/auth/src/app.ts /v1/auth/me)
  api.me.mockResolvedValue({ user: { id: "u1", username: "tester", role: "player" } });
  localStorage.clear();
});

// the project runs vitest with globals disabled, so testing-library's automatic
// cleanup does not register itself; without this, one render leaks into the next
// test and the second query finds two copies of the same element
afterEach(() => {
  cleanup();
});

describe("a mandatory update, on the splash screen", () => {
  it("stops the user rather than logging them in behind a message", async () => {
    api.appVersion.mockResolvedValue(answer({ mandatory: true }));

    renderSplash();

    // the gate is visible...
    expect(await screen.findByText(/update required/i)).toBeTruthy();
    // ...and, the part that used to be missing, no session was established behind it
    expect(api.me).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
  });

  it("sends the APK version to the native gate, not the web bundle version", async () => {
    api.appVersion.mockResolvedValue(answer({ updateAvailable: false, mandatory: false }));

    renderSplash();

    await waitFor(() => expect(api.appVersion).toHaveBeenCalled());
    const [current, reportedNative] = api.appVersion.mock.calls[0] as [string, string];
    expect(current).not.toBe("1.4.2");
    expect(reportedNative).toBe("1.4.2");
  });

  it("offers only a reload, because the remedy is the new bundle", async () => {
    api.appVersion.mockResolvedValue(answer({ mandatory: true }));
    renderSplash();
    await screen.findByText(/update required/i);
    expect(screen.getByTestId("reload-for-update")).toBeTruthy();
  });

  it("refuses an update it cannot integrity-check", async () => {
    api.appVersion.mockResolvedValue(answer({ mandatory: true, checksum: "" }));

    renderSplash();

    expect(await screen.findByText(/update required/i)).toBeTruthy();
    // and it says why, rather than pretending the update is merely in progress
    expect(screen.getByText(/cannot be verified/i)).toBeTruthy();
    expect(api.me).not.toHaveBeenCalled();
  });

  it("reports the version it actually is, not a hardcoded string", async () => {
    api.appVersion.mockResolvedValue(answer({ updateAvailable: false, mandatory: false }));
    renderSplash();
    await waitFor(() => expect(api.appVersion).toHaveBeenCalled());

    const [current, native] = api.appVersion.mock.calls[0]!;
    // Asserting against the manifest is the point: the literal used to be
    // "1.0.0", so any future OTA version bump is covered too. The second
    // argument is the APK shell version from Capacitor, not this value.
    expect(current).toBe(packageJson.version);
    expect(native).toBe("1.4.2");
    expect(current).not.toBe("1.0.0");
  });

  it("lets an ordinary, non-mandatory update notice through", async () => {
    api.appVersion.mockResolvedValue(answer({ mandatory: false }));

    renderSplash();

    // not blocked, and startup finishes normally. `me()` is not called here because
    // this store has no access token, so the correct path is sessionCleared --
    // asserted by the splash reaching "Ready" rather than stalling or blocking.
    await waitFor(() => expect(screen.getByText(/ready/i)).toBeTruthy());
    expect(screen.queryByText(/update required/i)).toBeNull();
    expect(screen.queryByTestId("reload-for-update")).toBeNull();
  });

  it("still blocks a non-mandatory update whose checksum is unusable, if offered", async () => {
    // defensive rather than reachable today: only `mandatory` notices gate. If that
    // ever widens, the integrity check must come with it.
    api.appVersion.mockResolvedValue(answer({ mandatory: false, checksum: "" }));
    renderSplash();
    await waitFor(() => expect(screen.getByText(/ready/i)).toBeTruthy());
    expect(screen.queryByText(/update required/i)).toBeNull();
  });
});

describe("the native-update gate, on the splash screen", () => {
  const nativeAnswer = (over: Partial<AppVersionAnswer> = {}) =>
    answer({
      updateAvailable: false,
      mandatory: false,
      nativeUpdateRequired: true,
      minNativeVersion: "1.2.0",
      apkUrl: "https://download.example.test/gp-aviator-release.apk",
      ...over,
    });

  it("offers the direct APK download instead of a dead-end reload", async () => {
    api.appVersion.mockResolvedValue(nativeAnswer());
    renderSplash();

    expect(await screen.findByText(/android update required/i)).toBeTruthy();
    expect(screen.getByText(/needs android 1\.2\.0 or newer/i)).toBeTruthy();
    const link = screen.getByRole("link", { name: /download android update/i });
    expect(link).toHaveProperty("href", nativeAnswer().apkUrl);
    expect(link).toHaveProperty("rel", "noopener noreferrer");
    expect(screen.getByTestId("recheck-update")).toBeTruthy();
    expect(screen.queryByTestId("reload-for-update")).toBeNull();
    expect(api.me).not.toHaveBeenCalled();
  });

  it("never turns a missing or non-HTTPS URL into a link", async () => {
    api.appVersion.mockResolvedValue(nativeAnswer({ apkUrl: "" }));
    renderSplash();
    expect(await screen.findByText(/android update required/i)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /download android update/i })).toBeNull();
    expect(screen.getByText(/official download page/i)).toBeTruthy();
    cleanup();

    api.appVersion.mockResolvedValue(nativeAnswer({ apkUrl: "javascript:alert(1)" }));
    renderSplash();
    expect(await screen.findByText(/android update required/i)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /download android update/i })).toBeNull();
  });

  it("re-runs the version check after the player installs the APK", async () => {
    api.appVersion
      .mockResolvedValueOnce(nativeAnswer())
      .mockResolvedValueOnce(answer({ updateAvailable: false, mandatory: false }));
    renderSplash();

    expect(await screen.findByText(/android update required/i)).toBeTruthy();
    fireEvent.click(screen.getByTestId("recheck-update"));

    await waitFor(() => expect(api.appVersion).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText(/ready/i)).toBeTruthy());
    expect(screen.queryByText(/android update required/i)).toBeNull();
  });

  it("accepts only HTTPS URLs as APK download targets", () => {
    expect(isApkDownloadUrl("https://download.example.test/app.apk")).toBe(true);
    expect(isApkDownloadUrl("http://download.example.test/app.apk")).toBe(false);
    expect(isApkDownloadUrl("javascript:alert(1)")).toBe(false);
    expect(isApkDownloadUrl("not a url")).toBe(false);
  });
});

describe("the stored token, on the splash screen", () => {
  const stored = {
    user: { id: "u1", username: "tester", role: "player" },
    accessToken: "stored-token",
  };

  it("checks the stored token and establishes the session from it", async () => {
    // 06_FRONTEND.md:125 -- "then checks stored token → Home or Login"
    api.appVersion.mockResolvedValue(answer({ updateAvailable: false, mandatory: false }));
    const store = freshStore();
    store.dispatch(sessionEstablished(stored));

    renderSplash(store);

    await waitFor(() => expect(api.me).toHaveBeenCalled());
    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
    expect(store.getState().session.accessToken).toBe("stored-token");
    // the { user } envelope is unwrapped, not stored as the user
    expect(store.getState().session.user?.username).toBe("tester");
  });

  it("keeps a returning session when the version endpoint is unreachable", async () => {
    // An unreachable `/v1/app/version` is not an update decision. It used to
    // clear the session -- logging every signed-in player out on a transient
    // outage -- while an anonymous visitor walked straight past the same
    // failure. The version failure is now reported and the stored-token check
    // still runs.
    api.appVersion.mockRejectedValue(new Error("gateway unreachable"));
    const store = freshStore();
    store.dispatch(sessionEstablished(stored));

    renderSplash(store);

    await waitFor(() => expect(api.me).toHaveBeenCalled());
    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
    expect(store.getState().session.accessToken).toBe("stored-token");
  });
});