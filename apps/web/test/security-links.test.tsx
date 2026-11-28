// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { NotificationList } from "../src/components/notification-list.js";
import { FiatDepositScreen } from "../src/features/wallet/payments-screens.js";
import { notificationAdded, notificationReducer, preferencesReducer, sessionReducer, type AppNotification } from "../src/app/store.js";

const api = vi.hoisted(() => ({ depositFiat: vi.fn() }));
vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return { ...actual, endpoints: { ...actual.endpoints, depositFiat: api.depositFiat } };
});

const navigate = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

function note(link: string): AppNotification {
  return {
    id: `n-${link}`,
    type: "system",
    title: "Notice",
    body: "Tap to open",
    at: Date.now(),
    read: false,
    link,
  };
}

function storeWith(items: AppNotification[]) {
  // Preference-based category muting is part of the merged notification list.
  const store = configureStore({
    reducer: { session: sessionReducer, notification: notificationReducer, preferences: preferencesReducer },
  });
  for (const item of items) store.dispatch(notificationAdded(item));
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.open = vi.fn();
});
afterEach(() => cleanup());

describe("notification deep links", () => {
  it("navigates within the app for a relative route", async () => {
    const store = storeWith([note("/wallet?tab=history#top")]);
    render(<Provider store={store}><NotificationList /></Provider>);
    fireEvent.click(screen.getByText("Notice"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/wallet?tab=history#top"));
  });

  it("refuses an off-site destination instead of handing it to the router", async () => {
    const store = storeWith([note("https://evil.example/phish")]);
    render(<Provider store={store}><NotificationList /></Provider>);
    fireEvent.click(screen.getByText("Notice"));
    await waitFor(() => expect(screen.getByText("Notice")).toBeTruthy());
    expect(navigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });
});

describe("fiat checkout links", () => {
  async function clickContinue() {
    render(<MemoryRouter><FiatDepositScreen /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /continue to provider/i }));
  }

  it("opens an allowlisted provider URL without exposing the opener", async () => {
    api.depositFiat.mockResolvedValue({ paymentId: "p1", redirectUrl: "https://pay.p2p.example/checkout/p1" });
    await clickContinue();
    await waitFor(() => expect(window.open).toHaveBeenCalledWith(
      "https://pay.p2p.example/checkout/p1", "_blank", "noopener,noreferrer",
    ));
    expect(screen.queryByText(/invalid checkout link/i)).toBeNull();
  });

  it("rejects a tampered checkout URL without opening it", async () => {
    api.depositFiat.mockResolvedValue({ paymentId: "p1", redirectUrl: "https://evil.example/checkout" });
    await clickContinue();
    await waitFor(() => expect(screen.getByText(/invalid checkout link/i)).toBeTruthy());
    expect(window.open).not.toHaveBeenCalled();
  });
});
