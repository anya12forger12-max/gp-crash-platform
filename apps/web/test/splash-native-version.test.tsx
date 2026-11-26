// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";

import { SplashScreen } from "../src/features/auth/splash-screen.js";
import { sessionReducer, feedReducer } from "../src/app/store.js";
import type { AppVersionAnswer } from "../src/api/client.js";

/**
 * The splash used `VITE_APP_VERSION` for BOTH version arguments. `current` is
 * the installed SPA bundle, but `native` is the APK shell reported by Capacitor
 * App.getInfo(). Sending the SPA version for both hid the native gate: the OTA
 * service compared min_native_version against a bundle version the OS had never
 * heard of.
 */
const mocks = vi.hoisted(() => ({
  appVersion: vi.fn(),
  me: vi.fn(),
  getAppInfo: vi.fn(),
}));

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    endpoints: { appVersion: mocks.appVersion, me: mocks.me },
  };
});

vi.mock("../src/lib/native-bridge.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/native-bridge.js")>(
    "../src/lib/native-bridge.js",
  );
  return { ...actual, getAppInfo: mocks.getAppInfo };
});

const upToDate = (): AppVersionAnswer => ({
  updateAvailable: false,
  version: "0.1.0",
  bundleUrl: "",
  checksum: "",
  mandatory: false,
  minNativeVersion: "0.0.0",
  nativeUpdateRequired: false,
  apkUrl: "",
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.appVersion.mockResolvedValue(upToDate());
  mocks.getAppInfo.mockResolvedValue({ name: "Aviator", version: "2.3.4", build: "42" });
});

afterEach(() => {
  cleanup();
});

function renderSplash() {
  const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer } });
  return render(
    <Provider store={store}>
      <SplashScreen />
    </Provider>,
  );
}

describe("splash version arguments", () => {
  it("reports the APK shell version separately from the installed bundle", async () => {
    renderSplash();
    await waitFor(() => expect(mocks.appVersion).toHaveBeenCalled());

    const [current, native] = mocks.appVersion.mock.calls[0]!;
    expect(native).toBe("2.3.4");
    expect(current).toBe("0.1.0");
    expect(native).not.toBe(current);
  });

  it("uses the OTA-installed bundle version as current after an update", async () => {
    localStorage.setItem("gp.ota.bundleVersion", "0.9.7");
    renderSplash();
    await waitFor(() => expect(mocks.appVersion).toHaveBeenCalled());

    const [current, native] = mocks.appVersion.mock.calls[0]!;
    expect(current).toBe("0.9.7");
    expect(native).toBe("2.3.4");
  });
});
