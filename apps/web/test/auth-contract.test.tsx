// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactElement } from "react";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";

import { LoginScreen, RegisterScreen, ForgotPasswordScreen } from "../src/features/auth/auth-screens.js";
import { store, sessionCleared, sessionEstablished } from "../src/app/store.js";
import { endpoints } from "../src/api/client.js";
import { logoutSession } from "../src/lib/logout.js";

/**
 * The auth contract between these screens and the auth service, pinned.
 *
 * Two defects were found by driving the real screen in a browser against the
 * live stack, both invisible to every other test because the client's types
 * were wrong rather than the code:
 *
 *  1. The forms never sent `appVersion`, which `registerBodySchema` /
 *     `loginBodySchema` require and `docs/specs/02_API.md:37-38` mandates.
 *     The service answered 400 VALIDATION_ERROR for every sign-up and sign-in
 *     the browser ever submitted — the screen could not be used at all.
 *
 *  2. The response was typed flat (`{ user, accessToken, refreshToken }`) while
 *     auth nests the pair (`{ user, tokens: { accessToken, refreshToken } }`),
 *     so the screens dispatched `accessToken: undefined`: a "signed in" session
 *     with no token, and every later request sent unauthenticated.
 *
 * Both are asserted here through the real `api()` and the real store, with only
 * `fetch` stubbed — the point is the bytes on the wire and the state that
 * results, which is exactly what the browser saw.
 */

const ACCESS = "access-token-fixture";
const REFRESH = "refresh-token-fixture";

const user = { id: "user-1", username: "contractuser", email: null, role: "player" };
const sessionEnvelope = {
  request_id: "req-1",
  success: true,
  data: { user, tokens: { accessToken: ACCESS, refreshToken: REFRESH } },
};

const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => {
  const body = JSON.stringify(sessionEnvelope);
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
});

function renderScreen(screenEl: ReactElement) {
  return render(
    <Provider store={store}>
      <MemoryRouter>{screenEl}</MemoryRouter>
    </Provider>,
  );
}

/** The JSON body the screen actually sent, parsed. */
function sentBody(callIndex = 0): Record<string, unknown> {
  const call = fetchMock.mock.calls[callIndex];
  const init = call?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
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

describe("register screen against the auth contract", () => {
  it("sends appVersion and stores the nested token pair", async () => {
    renderScreen(<RegisterScreen />);
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "contractuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "live-verify-pass1" } });
    const signUp = screen.getByRole("button", { name: /sign up/i }) as HTMLButtonElement;
    // an explicit declaration is required before the account can be created
    expect(signUp.disabled).toBe(true);
    fireEvent.click(screen.getByTestId("consent-confirm"));
    expect(signUp.disabled).toBe(false);
    fireEvent.click(signUp);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const body = sentBody();
    // the 400: without this field the service refuses the payload
    expect(typeof body.appVersion).toBe("string");
    expect((body.appVersion as string).length).toBeGreaterThan(0);
    expect(body.ageConfirmed).toBe(true);
    // the server compares these against its current constants and records them
    expect(body.consent).toMatchObject({
      accepted: true,
      termsVersion: expect.any(String),
      privacyPolicyVersion: expect.any(String),
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/register");

    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
    const session = store.getState().session;
    // the undefined-token bug: the pair lives under `tokens`, not at the root
    expect(session.accessToken).toBe(ACCESS);
    expect(session.refreshToken).toBe(REFRESH);
    expect(session.user?.username).toBe("contractuser");
  });
});

describe("login screen against the auth contract", () => {
  it("sends appVersion and stores the nested token pair", async () => {
    renderScreen(<LoginScreen />);
    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "contractuser" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "live-verify-pass1" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const body = sentBody();
    expect(typeof body.appVersion).toBe("string");
    expect((body.appVersion as string).length).toBeGreaterThan(0);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/login");

    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
    const session = store.getState().session;
    expect(session.accessToken).toBe(ACCESS);
    expect(session.refreshToken).toBe(REFRESH);
    expect(session.user?.username).toBe("contractuser");
  });

  it("submits through a real form so Enter and the submit button share one path", async () => {
    renderScreen(<LoginScreen />);
    const signIn = screen.getByRole("button", { name: /sign in/i }) as HTMLButtonElement;
    expect(signIn.type).toBe("submit");
    const form = signIn.closest("form");
    expect(form).not.toBeNull();

    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "contractuser" },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "live-verify-pass1" } });
    // the browser's implicit submission (Enter) dispatches submit on this form
    fireEvent.submit(form!);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ login: "contractuser", password: "live-verify-pass1" });
    await waitFor(() => expect(store.getState().session.status).toBe("authenticated"));
  });
});

describe("me() against the auth contract", () => {
  it("unwraps the { user } envelope the service actually returns", async () => {
    // auth answers `data: { user }` (services/auth/src/app.ts /v1/auth/me);
    // treating the envelope as the user would store `{ user: {...} }`
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ request_id: "req-2", success: true, data: { user } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const me = await endpoints.me();
    expect(me).toHaveProperty("user");
    expect(me.user.id).toBe("user-1");
    expect(me.user.username).toBe("contractuser");
  });
});

describe("logout against the auth contract", () => {
  const establish = () => store.dispatch(sessionEstablished({
    user: { ...user, email: undefined },
    accessToken: ACCESS,
    refreshToken: REFRESH,
  }));

  it("revokes the server session before clearing the local one", async () => {
    establish();
    await logoutSession(store.dispatch);

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/logout");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    // Fastify answers 400 to an empty body labelled application/json, so a
    // bodyless logout must not send that header.
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
    expect(store.getState().session.status).toBe("anonymous");
  });

  it("still clears the local session when the server cannot be reached", async () => {
    establish();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await logoutSession(store.dispatch);
    expect(store.getState().session.status).toBe("anonymous");
  });
});

describe("forgot-password screen against the auth contract", () => {
  it("requests an OTP, then submits it with the new password", async () => {
    renderScreen(<ForgotPasswordScreen />);
    fireEvent.change(screen.getByLabelText(/email, phone or username/i), {
      target: { value: "player@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: /send reset code/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/auth/password/forgot");
    expect(sentBody()).toEqual({ login: "player@example.test" });

    fireEvent.change(await screen.findByLabelText(/6-digit code/i), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText(/new password/i), { target: { value: "new-secure-pass" } });
    fireEvent.click(screen.getByRole("button", { name: /reset password/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/v1/auth/password/reset");
    expect(sentBody(1)).toEqual({
      login: "player@example.test",
      otp: "123456",
      newPassword: "new-secure-pass",
    });
  });
});
