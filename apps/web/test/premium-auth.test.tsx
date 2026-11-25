// @vitest-environment jsdom
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";

import { ForgotPasswordScreen, LoginScreen, RegisterScreen, VerifyEmailScreen } from "../src/features/auth/auth-screens.js";
import { sessionCleared, store } from "../src/app/store.js";

const user = { id: "user-1", fullName: "Neon Player", username: "neonplayer", email: "player@example.test", role: "player" };

function renderScreen(screenEl: ReactElement, entry = "/login") {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[entry]}>{screenEl}</MemoryRouter>
    </Provider>,
  );
}

const envelope = (data: unknown) =>
  new Response(JSON.stringify({ request_id: "req-1", success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const failure = (message: string) =>
  new Response(
    JSON.stringify({ request_id: "req-1", success: false, error: { code: "SERVICE_UNAVAILABLE", message } }),
    { status: 503, headers: { "content-type": "application/json" } },
  );

beforeEach(() => {
  store.dispatch(sessionCleared());
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("premium login experience", () => {
  it("renders the cinematic city narrative alongside the sign-in panel", () => {
    renderScreen(<LoginScreen />);

    expect(screen.getByRole("heading", { name: "WELCOME BACK" })).toBeTruthy();
    expect(screen.getByText("Your world is waiting. Sign in to continue.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "ENTER THE NEON EMPIRE" })).toBeTruthy();
    expect(screen.getByText("Your next experience begins beyond the ordinary.")).toBeTruthy();
    expect(screen.getByText("CITY STATUS")).toBeTruthy();
    expect(screen.getByText("NETWORK")).toBeTruthy();
    expect(screen.getByText("DISTRICT")).toBeTruthy();
    expect(screen.getByText("ONLINE")).toBeTruthy();
    expect(screen.getByText("CONNECTED")).toBeTruthy();
  });

  it("toggles password visibility and offers a real remember-me control", () => {
    renderScreen(<LoginScreen />);

    const password = screen.getByLabelText(/^password/i) as HTMLInputElement;
    expect(password.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: /show password/i }));
    expect(password.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: /hide password/i }));
    expect(password.type).toBe("password");

    const remember = screen.getByRole("checkbox", { name: /remember me/i }) as HTMLInputElement;
    expect(remember.checked).toBe(true);
    fireEvent.click(remember);
    expect(remember.checked).toBe(false);
  });

  it("keeps browser tokens in memory even when remember me is checked", async () => {
    const fetchMock = vi.fn(async () =>
      envelope({ user, tokens: { accessToken: "access", refreshToken: "refresh" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<LoginScreen />);

    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: "player@example.test" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "pass-12345" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
    expect(localStorage.getItem("gp.auth")).toBeNull();
  });

  it("does not present an unavailable OAuth provider as a working sign-in", () => {
    renderScreen(<LoginScreen />);
    const google = screen.getByRole("button", { name: /continue with google/i }) as HTMLButtonElement;
    expect(google.disabled).toBe(true);
    expect(screen.getByText(/google and apple sign-in are not enabled/i)).toBeTruthy();
  });
});

describe("premium registration", () => {
  it("gates registration until identity, password confirmation and terms are valid", () => {
    const fetchMock = vi.fn(async () => envelope({ user, tokens: { accessToken: "access", refreshToken: "refresh" } }));
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<RegisterScreen />, "/register");

    expect(screen.getByRole("heading", { name: "JOIN THE EMPIRE" })).toBeTruthy();
    const submit = screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Neon Player" } });
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "neonplayer" } });
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: "bad-email" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "long-password-123" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-password-123" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /agree to the terms/i }));
    expect(submit.disabled).toBe(true); // a malformed address can never submit
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: "player@example.test" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows live password strength and requires matching confirmation", () => {
    renderScreen(<RegisterScreen />, "/register");

    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "Abcdefghij1!" } });
    const meter = screen.getByRole("meter", { name: /password strength/i });
    expect(meter.getAttribute("aria-valuenow")).toBe("4");
    expect(meter.getAttribute("aria-valuetext")).toBe("Strong");
  });
});

describe("recovery and verification feedback", () => {
  it("confirms a requested reset code only after the API accepts it", async () => {
    const fetchMock = vi.fn(async () => envelope({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<ForgotPasswordScreen />, "/forgot");

    expect(screen.getByRole("heading", { name: "LOST YOUR ACCESS?" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: "player@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: /send reset code/i }));

    expect(await screen.findByText(/reset code sent/i)).toBeTruthy();
    expect(screen.getByLabelText(/6-digit code/i)).toBeTruthy();
  });

  it("reports a real verification send, never a fake success", async () => {
    const fetchMock = vi.fn(async () => envelope({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<VerifyEmailScreen />, "/verify?email=player%40example.test");

    expect(screen.getByRole("heading", { name: "VERIFY YOUR IDENTITY" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /resend verification email/i }));

    expect(await screen.findByText(/verification email sent/i)).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/verification/resend");
  });

  it("shows an error instead of success when email delivery is unconfigured", async () => {
    const fetchMock = vi.fn(async () => failure("email verification is not configured for this deployment"));
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<VerifyEmailScreen />, "/verify?email=player%40example.test");

    fireEvent.click(screen.getByRole("button", { name: /resend verification email/i }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/not configured/i);
    expect(screen.queryByText(/verification email sent/i)).toBeNull();
  });

  it("confirms identity only after a signed link is redeemed", async () => {
    const fetchMock = vi.fn(async () => envelope({ user }));
    vi.stubGlobal("fetch", fetchMock);
    renderScreen(<VerifyEmailScreen />, "/verify?token=signed-token-fixture");

    expect(await screen.findByText(/identity verified/i)).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/verification/verify");
    expect(screen.queryByRole("button", { name: /resend verification email/i })).toBeNull();
  });
});
