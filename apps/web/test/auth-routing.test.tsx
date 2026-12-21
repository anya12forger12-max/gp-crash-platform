// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router-dom";

// These are the exact guards router.tsx wraps its auth routes with (and
// re-exports); importing them from here avoids pulling every lazy screen into
// the test graph.
import {
  GuestOnly,
  RequireAuth,
  authReturnPath,
  ForgotPasswordScreen,
  LoginScreen,
  RegisterScreen,
} from "../src/features/auth/auth-screens.js";
import { store, sessionCleared, sessionEstablished } from "../src/app/store.js";

interface RouteState {
  from?: string;
  passwordReset?: boolean;
}

const ACCESS = "access-token-fixture";
const REFRESH = "refresh-token-fixture";
const user = { id: "user-1", username: "contractuser", email: null, role: "player" };
const sessionData = { user, tokens: { accessToken: ACCESS, refreshToken: REFRESH } };

function json(data: unknown) {
  return new Response(JSON.stringify({ request_id: "req-1", success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn(async (url: unknown) =>
  json(/\/auth\/(login|register)$/.test(String(url)) ? sessionData : { ok: true }),
);

function establish() {
  store.dispatch(sessionEstablished({
    user: { ...user, email: undefined },
    accessToken: ACCESS,
    refreshToken: REFRESH,
  }));
}

/** See both the location and how it got there (replace keeps login out of history). */
function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const from = (location.state as RouteState | null)?.from ?? "";
  return <div data-testid="route">{`${location.pathname}|${navigationType}|${from}`}</div>;
}

function route(): string {
  return screen.getByTestId("route").textContent ?? "";
}

function renderAt(
  element: ReactElement,
  entry: string | { pathname: string; state: RouteState },
) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[entry]}>
        {element}
        <LocationProbe />
      </MemoryRouter>
    </Provider>,
  );
}

function submitVia(button: HTMLElement) {
  expect(button.getAttribute("type")).toBe("submit");
  const form = button.closest("form");
  expect(form).not.toBeNull();
  fireEvent.submit(form!);
}

beforeEach(() => {
  store.dispatch(sessionCleared());
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("auth route guards", () => {
  it("sends an anonymous deep link to login with replace and the original path", async () => {
    // Routes matter: the real router swaps in LoginScreen, unmounting Navigate.
    renderAt(
      <Routes>
        <Route path="/wallet" element={<RequireAuth><p>Gated content</p></RequireAuth>} />
        <Route path="/login" element={<p>Login destination</p>} />
      </Routes>,
      "/wallet",
    );
    await waitFor(() => expect(route()).toBe("/login|REPLACE|/wallet"));
    expect(screen.queryByText("Gated content")).toBeNull();
  });

  it("keeps an unknown path as the destination", async () => {
    renderAt(
      <Routes>
        <Route path="*" element={<RequireAuth><p>Gated content</p></RequireAuth>} />
        <Route path="/login" element={<p>Login destination</p>} />
      </Routes>,
      "/no/such/page",
    );
    await waitFor(() => expect(route()).toBe("/login|REPLACE|/no/such/page"));
  });

  it("redirects a signed-in visitor to the deep link instead of showing login", async () => {
    establish();
    renderAt(
      <Routes>
        <Route path="/login" element={<GuestOnly><p>Login form</p></GuestOnly>} />
        <Route path="/wallet" element={<p>Wallet destination</p>} />
      </Routes>,
      { pathname: "/login", state: { from: "/wallet" } },
    );
    await waitFor(() => expect(route()).toBe("/wallet|REPLACE|"));
    expect(screen.queryByText("Login form")).toBeNull();
  });

  it("redirects a signed-in visitor home when there is no deep link", async () => {
    establish();
    renderAt(
      <Routes>
        <Route path="/register" element={<GuestOnly><p>Register form</p></GuestOnly>} />
        <Route path="/" element={<p>Home destination</p>} />
      </Routes>,
      "/register",
    );
    await waitFor(() => expect(route()).toBe("/|REPLACE|"));
    expect(authReturnPath({ from: "/forgot" })).toBeNull();
  });
});

describe("returning to the original destination", () => {
  it("signs in through a real form and replaces login with the deep link", async () => {
    renderAt(<LoginScreen />, { pathname: "/login", state: { from: "/wallet" } });
    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "contractuser" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "live-verify-pass1" } });
    submitVia(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(route()).toBe("/wallet|REPLACE|"));
    expect(store.getState().session.accessToken).toBe(ACCESS);
  });

  it("honours the deep link after registration too", async () => {
    renderAt(<RegisterScreen />, { pathname: "/register", state: { from: "/history" } });
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "contractuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "live-verify-pass1" } });
    fireEvent.click(screen.getByTestId("consent-confirm"));
    submitVia(screen.getByRole("button", { name: /sign up/i }));

    await waitFor(() => expect(route()).toBe("/history|REPLACE|"));
  });

  it("carries the destination through password reset, login, and back to the player", async () => {
    function AuthRoutes() {
      return (
        <Routes>
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/forgot" element={<ForgotPasswordScreen />} />
          <Route path="*" element={<p>Original destination</p>} />
        </Routes>
      );
    }
    renderAt(<AuthRoutes />, { pathname: "/login", state: { from: "/wallet" } });

    fireEvent.click(screen.getByRole("link", { name: /forgot password/i }));
    await waitFor(() => expect(route()).toBe("/forgot|PUSH|/wallet"));

    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "player@example.test" },
    });
    submitVia(screen.getByRole("button", { name: /send reset code/i }));
    fireEvent.change(await screen.findByLabelText(/6-digit code/i), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText(/new password/i), { target: { value: "new-secure-pass" } });
    submitVia(screen.getByRole("button", { name: /reset password/i }));

    await waitFor(() => expect(route()).toBe("/login|REPLACE|/wallet"));
    expect(screen.getByRole("status").textContent).toContain("Password updated");

    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "player@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "new-secure-pass" } });
    submitVia(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(route()).toBe("/wallet|REPLACE|"));
  });
});
