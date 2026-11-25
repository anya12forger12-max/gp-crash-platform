// @vitest-environment jsdom
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

import { LoginScreen, RegisterScreen } from "../src/features/auth/auth-screens.js";
import { sessionCleared, store } from "../src/app/store.js";

const user = { id: "user-1", username: "redirectuser", email: null, role: "player" };
const fetchMock = vi.fn(async () =>
  new Response(
    JSON.stringify({
      request_id: "req-1",
      success: true,
      data: { user, tokens: { accessToken: "access", refreshToken: "refresh" } },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  ),
);

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderAt(path: string, state: unknown, screenEl: ReactElement) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[{ pathname: path, state }]}>
        <Routes>
          <Route path="/login" element={screenEl} />
          <Route path="/register" element={screenEl} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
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

describe("post-auth destination", () => {
  it("returns a login visitor to the game they originally tried to open", async () => {
    renderAt("/login", { from: "/crash" }, <LoginScreen />);
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "redirectuser" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "pass-12345" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/crash"));
  });

  it("returns a newly registered visitor to the game they originally tried to open", async () => {
    renderAt("/register", { from: "/poker" }, <RegisterScreen />);
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Redirect Player" } });
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "redirectuser" } });
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: "redirect@example.test" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "pass-12345" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "pass-12345" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /agree to the terms/i }));
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/poker"));
  });

  it("refuses a protocol-relative redirect supplied in router state", async () => {
    renderAt("/login", { from: "//evil.test" }, <LoginScreen />);
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "redirectuser" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "pass-12345" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });
});
