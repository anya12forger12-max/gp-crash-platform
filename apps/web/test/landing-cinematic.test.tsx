// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactElement } from "react";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, useLocation } from "react-router-dom";

import { LandingScreen } from "../src/features/landing/landing-screen.js";
import { LoginScreen, RegisterScreen } from "../src/features/auth/auth-screens.js";
import {
  sessionReducer, feedReducer, chatReducer, notificationReducer, preferencesReducer,
  sessionCleared,
} from "../src/app/store.js";

/**
 * The public home is a cinematic introduction, not a separate demo app. These
 * tests pin that every section and call-to-action resolves inside the real
 * application, that the copy stays honest, and that motion obeys the global
 * reduced-motion contract.
 */

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}|${JSON.stringify(location.state ?? null)}`}</span>;
}

function renderLanding() {
  return render(
    <MemoryRouter>
      <LandingScreen />
      <LocationProbe />
    </MemoryRouter>,
  );
}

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

function renderAuth(element: ReactElement, state: unknown) {
  return render(
    <Provider store={makeStore()}>
      <MemoryRouter initialEntries={[{ pathname: "/register", state }]}>
        {element}
        <LocationProbe />
      </MemoryRouter>
    </Provider>,
  );
}

const where = () => screen.getByTestId("location").textContent;

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

function setReducedMotion(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionCleared();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
  if (originalScrollIntoView) Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

describe("cinematic public landing", () => {
  it("renders every story section and keeps all in-page anchors resolvable", () => {
    const { container } = renderLanding();
    const ids = [
      "main-content", "experience", "entrance", "games", "rewards", "vip",
      "tournaments", "community", "final", "about",
    ];
    for (const id of ids) expect(container.querySelector(`#${id}`), id).not.toBeNull();

    const anchors = [...container.querySelectorAll('a[href^="#"]')]
      .map((anchor) => anchor.getAttribute("href")!.slice(1));
    expect(anchors.length).toBeGreaterThan(0);
    for (const anchor of anchors) expect(ids, anchor).toContain(anchor);
    expect(screen.getByRole("link", { name: "NeonVegas home" })).toBeTruthy();
    const navigation = container.querySelector('nav[aria-label="Homepage sections"]');
    expect(navigation?.textContent).toContain("Home");
    expect(navigation?.textContent).toContain("Games");
    expect(navigation?.textContent).toContain("VIP");
  });

  // Ported from main's landing regression: the stable onDismiss callback keeps
  // the toast timer alive when an unrelated state change re-renders the page.
  it("keeps a toast's dismissal clock running across unrelated re-renders", () => {
    vi.useFakeTimers();
    try {
      const view = renderLanding();
      fireEvent.click(screen.getByRole("button", { name: /claim demo credits/i }));
      expect(screen.getByRole("status")).toBeTruthy();

      act(() => vi.advanceTimersByTime(1200));
      view.rerender(
        <MemoryRouter>
          <LandingScreen />
        </MemoryRouter>,
      );
      act(() => vi.advanceTimersByTime(1300));

      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends game cards and gated tools to real routes through registration", () => {
    renderLanding();

    fireEvent.click(screen.getByRole("button", { name: /Neon Crash/i }));
    expect(where()).toBe('/register|{"from":"/crash"}');

    fireEvent.click(screen.getByRole("button", { name: /Search — available after sign-in/i }));
    expect(where()).toBe('/register|{"from":"/command"}');

    fireEvent.click(screen.getByRole("button", { name: /Notifications — available after sign-in/i }));
    expect(where()).toBe('/register|{"from":"/notifications"}');

    fireEvent.click(screen.getByRole("button", { name: /Profile — available after sign-in/i }));
    expect(where()).toBe('/register|{"from":"/profile"}');
  });

  it("maps tournament, rewards, VIP and fairness CTAs onto existing surfaces", () => {
    renderLanding();

    fireEvent.click(screen.getByRole("button", { name: /View leaderboard/i }));
    expect(where()).toBe('/register|{"from":"/leaderboard"}');

    fireEvent.click(screen.getByRole("button", { name: /View rewards/i }));
    expect(where()).toBe('/register|{"from":"/rewards"}');

    fireEvent.click(screen.getByRole("button", { name: /Enter the lounge/i }));
    expect(where()).toBe('/register|{"from":"/vip"}');

    fireEvent.click(screen.getByRole("button", { name: /Verify fairness/i }));
    expect(where()).toBe('/register|{"from":"/fairness"}');

    fireEvent.click(screen.getByRole("button", { name: /Open support/i }));
    expect(where()).toBe("/support|null");
  });

  it("labels the showcase honestly and invents no live players, events or winners", () => {
    const { container } = renderLanding();
    expect(screen.getByText(/Demo credits only/i)).toBeTruthy();
    expect(screen.getAllByText(/No real-money gambling/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Editorial showcase · not a live ranking/i)).toBeTruthy();
    expect(screen.getByText(/No fabricated player counts or live status badges/i)).toBeTruthy();

    const copy = container.textContent ?? "";
    expect(copy).not.toMatch(/\b\d[\d,]*\s*(players online|active players|live now|winners today)\b/i);
    expect(copy).not.toMatch(/\b\d+\s*(entrants|live events|tournaments running)\b/i);
    expect(copy).not.toMatch(/\b\d+%\s*(cashback|rakeback|win rate)\b/i);
  });

  it("applies restrained parallax when motion is allowed", () => {
    const { container } = renderLanding();
    const city = container.querySelector(".cinematic-city") as unknown as HTMLElement;
    expect(city).not.toBeNull();
    expect(city.style.getPropertyValue("--city-mid-x")).toMatch(/px$/);
    expect(city.style.getPropertyValue("--city-holo-y")).toMatch(/px$/);
  });

  it("disables entrance tilt, city parallax and smooth scrolling for reduced motion", () => {
    setReducedMotion(true);
    const { container } = renderLanding();
    const entrance = container.querySelector(".cinematic-entrance") as HTMLElement;
    const city = container.querySelector(".cinematic-city") as unknown as HTMLElement;

    fireEvent.pointerMove(entrance, { pointerType: "mouse", clientX: 400, clientY: 200 });
    expect(entrance.style.getPropertyValue("--gate-x")).toBe("");
    expect(city.style.getPropertyValue("--city-mid-x")).toBe("");

    fireEvent.click(screen.getByRole("button", { name: /Explore the games/i }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: "auto" }),
    );
  });
});

describe("auth return destinations", () => {
  const envelope = {
    request_id: "req-landing",
    success: true,
    data: {
      user: { id: "u1", username: "returnuser", email: null, role: "player" },
      tokens: { accessToken: "access", refreshToken: "refresh" },
    },
  };
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(envelope), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  it("returns a registered user to the CTA destination after sign-in", async () => {
    renderAuth(<LoginScreen />, { from: "/leaderboard" });
    fireEvent.change(screen.getByLabelText(/email, phone or username/i), { target: { value: "returnuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "a-secure-password" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(where()).toBe("/leaderboard|null"));
  });

  it("returns a new user to the game they chose after registration", async () => {
    renderAuth(<RegisterScreen />, { from: "/crash" });
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "returnuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "a-secure-password" } });
    fireEvent.click(screen.getByTestId("consent-confirm"));
    fireEvent.click(screen.getByRole("button", { name: /sign up/i }));

    await waitFor(() => expect(where()).toBe("/crash|null"));
  });

  it("rejects a crafted external destination and falls back to the lobby", async () => {
    renderAuth(<LoginScreen />, { from: "https://example.invalid/phishing" });
    fireEvent.change(screen.getByLabelText(/email, phone or username/i), { target: { value: "returnuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "a-secure-password" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(where()).toBe("/|null"));
  });
});
