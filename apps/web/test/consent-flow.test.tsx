// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { PRIVACY_VERSION, TERMS_VERSION } from "@gp/shared-types/legal";

import { RegisterScreen } from "../src/features/auth/auth-screens.js";
import { ConsentGate } from "../src/features/auth/consent-gate.js";
import { store, consentRequiredChanged, sessionCleared } from "../src/app/store.js";

/**
 * The consent step: one unchecked checkbox on sign-up, tappable document
 * links that never tick it, and the blocking re-consent gate after a version
 * change.
 */

const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) =>
  new Response(
    JSON.stringify({
      request_id: "req-1",
      success: true,
      data: { user: { id: "user-1", username: "consentuser", email: null, role: "player" }, tokens: { accessToken: "a", refreshToken: "r" } },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  ),
);

function renderWithProviders(el: React.ReactElement) {
  return render(
    <Provider store={store}>
      <MemoryRouter>{el}</MemoryRouter>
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

describe("sign-up consent", () => {
  it("is unchecked by default, blocks sign-up, and enables it only when ticked", () => {
    renderWithProviders(<RegisterScreen />);
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "consentuser" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "consent-pass-1" } });

    const box = screen.getByTestId("consent-confirm") as HTMLInputElement;
    const signUp = screen.getByRole("button", { name: /sign up/i }) as HTMLButtonElement;
    expect(box.checked).toBe(false);
    expect(signUp.disabled).toBe(true);

    fireEvent.click(box);
    expect(box.checked).toBe(true);
    expect(signUp.disabled).toBe(false);
  });

  it("links to both documents without ticking the box", () => {
    renderWithProviders(<RegisterScreen />);
    const box = screen.getByTestId("consent-confirm") as HTMLInputElement;
    const terms = screen.getByRole("link", { name: "Terms and Conditions" });
    const privacy = screen.getByRole("link", { name: "Privacy Policy" });
    expect(terms.getAttribute("href")).toBe("/legal/terms");
    expect(privacy.getAttribute("href")).toBe("/legal/privacy");

    fireEvent.click(terms);
    fireEvent.click(privacy);
    expect(box.checked).toBe(false);
  });
});

describe("re-consent gate", () => {
  it("appears for a stale acceptance and clears only after the server records it", async () => {
    store.dispatch(consentRequiredChanged(true));
    renderWithProviders(<ConsentGate />);

    const accept = screen.getByRole("button", { name: /accept and continue/i }) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    fireEvent.click(screen.getByTestId("reconsent-confirm"));
    fireEvent.click(accept);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v1/auth/consent");
    expect(JSON.parse(String(init.body))).toEqual({
      accepted: true,
      termsVersion: TERMS_VERSION,
      privacyPolicyVersion: PRIVACY_VERSION,
    });
    await waitFor(() => expect(store.getState().session.consentRequired).toBe(false));
  });
});
