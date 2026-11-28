// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";

import { UpdateGate } from "../src/features/auth/update-gate.js";
import { SplashScreen } from "../src/features/auth/splash-screen.js";
import { sessionReducer, feedReducer } from "../src/app/store.js";
import type { AppVersionAnswer } from "../src/api/client.js";

const api = vi.hoisted(() => ({
  appVersion: vi.fn(),
  me: vi.fn(),
}));

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return { ...actual, endpoints: { ...actual.endpoints, appVersion: api.appVersion, me: api.me } };
});

const answer = (over: Partial<AppVersionAnswer> = {}): AppVersionAnswer => ({
  updateAvailable: true,
  version: "1.2.0",
  bundleUrl: "https://cdn.example.test/1.2.0.zip",
  checksum: "a".repeat(64),
  mandatory: true,
  minNativeVersion: "1.0.0",
  nativeUpdateRequired: false,
  apkUrl: "",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.me.mockResolvedValue({ user: { id: "u1", username: "tester", role: "player" } });
});

afterEach(() => cleanup());

describe("the global update gate", () => {
  it("does not render any route until the version decision is in", async () => {
    let release!: (v: AppVersionAnswer) => void;
    api.appVersion.mockImplementation(() => new Promise<AppVersionAnswer>((r) => (release = r)));
    render(
      <UpdateGate>
        <div data-testid="protected">protected route</div>
      </UpdateGate>,
    );
    expect(screen.queryByTestId("protected")).toBeNull();
    expect(screen.getByText(/checking for updates/i)).toBeTruthy();
    // The native shell version is read before the OTA request, so wait for the
    // controlled promise to be created rather than assuming it is synchronous.
    await waitFor(() => expect(typeof release).toBe("function"));
    release(answer({ updateAvailable: false, mandatory: false }));
    await waitFor(() => expect(screen.getByTestId("protected")).toBeTruthy());
  });

  it("blocks a public route on a mandatory update", async () => {
    api.appVersion.mockResolvedValue(answer());
    render(
      <UpdateGate>
        <div data-testid="protected">protected route</div>
      </UpdateGate>,
    );
    await waitFor(() => expect(screen.getByText(/update required/i)).toBeTruthy());
    expect(screen.queryByTestId("protected")).toBeNull();
  });

  it("shares one version check with the splash instead of checking twice", async () => {
    api.appVersion.mockResolvedValue(answer({ updateAvailable: false, mandatory: false }));
    const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer } });
    render(
      <Provider store={store}>
        <UpdateGate>
          <SplashScreen />
        </UpdateGate>
      </Provider>,
    );
    await waitFor(() => expect(screen.getByText(/ready/i)).toBeTruthy());
    expect(api.appVersion).toHaveBeenCalledTimes(1);
  });
});
