// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";

import {
  feedReducer,
  chatReducer,
  notificationReducer,
  preferencesReducer,
  sessionCleared,
  sessionReducer,
  sessionRevoked,
} from "../src/app/store.js";
import { LoginScreen } from "../src/features/auth/auth-screens.js";
import { AppShell } from "../src/components/app-shell.js";
import {
  clearReducedMotionCache,
  prefersReducedMotion,
} from "../src/features/crash/prompt4.js";

/** jsdom has no matchMedia; the shell reads it for the system theme. */
function stubMatchMedia(getMatches: () => boolean = () => false) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      get matches() { return getMatches(); },
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      // framer-motion still uses the legacy MediaQueryList API in jsdom.
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
}

beforeEach(() => stubMatchMedia());

function makeStore() {
  return configureStore({
    reducer: {
      session: sessionReducer,
      feed: feedReducer,
      chat: chatReducer,
      notification: notificationReducer,
      preferences: preferencesReducer,
    },
  });
}

describe("forced sign-outs", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the revocation reason on the login screen and clears it on a fresh sign-in", async () => {
    const store = makeStore();
    store.dispatch(sessionRevoked("This account has been suspended. Contact support if you believe this is a mistake."));
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route path="/login" element={<LoginScreen />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText(/account has been suspended/)).toBeTruthy();
    store.dispatch(sessionCleared());
    await waitFor(() => expect(screen.queryByText(/account has been suspended/)).toBeNull());
  });
});

describe("app chrome", () => {
  afterEach(() => cleanup());

  it("uses the unified NeonVegas brand and shared site destinations", () => {
    const store = makeStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell><p>Home content</p></AppShell>
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByRole("button", { name: "NeonVegas home" })).toBeTruthy();
    const siteNavigation = screen.getByRole("navigation", { name: "Site sections" });
    expect(siteNavigation.querySelector('a[href="/"]')?.textContent).toBe("Home");
    expect(siteNavigation.querySelector('a[href="/discover"]')?.textContent).toBe("Games");
    expect(siteNavigation.querySelector('a[href="/vip"]')?.textContent).toBe("VIP");
  });

  it("closes the command palette when the route changes without its own onClose", async () => {
    const store = makeStore();

    function Navigator() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate("/wallet")}>Go to wallet</button>;
    }

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <p>Home content</p>
            <Navigator />
          </AppShell>
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText("Open command bar"));
    expect(await screen.findByRole("combobox")).toBeTruthy();

    // Browser/toolbar navigation changes the pathname without calling the
    // palette's onClose. The shell must dismiss its own overlay.
    fireEvent.click(screen.getByRole("button", { name: "Go to wallet" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  });
});

describe("crash reduced motion", () => {
  let listeners: Array<() => void>;
  let matches: boolean;

  beforeEach(() => {
    listeners = [];
    matches = false;
    clearReducedMotionCache();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        get matches() { return matches; },
        media: query,
        addEventListener: (_: string, fn: () => void) => listeners.push(fn),
        removeEventListener: (_: string, fn: () => void) => {
          listeners = listeners.filter((l) => l !== fn);
        },
      }),
    });
  });

  afterEach(() => {
    clearReducedMotionCache();
    stubMatchMedia();
  });

  it("follows an OS preference changed after the first read, and unsubscribes on reset", () => {
    expect(prefersReducedMotion()).toBe(false);
    expect(listeners).toHaveLength(1);

    matches = true;
    // the fake media query dispatches through the stored listener directly
    for (const listener of listeners) listener();
    expect(prefersReducedMotion()).toBe(true);

    clearReducedMotionCache();
    expect(listeners).toHaveLength(0);
  });
});
