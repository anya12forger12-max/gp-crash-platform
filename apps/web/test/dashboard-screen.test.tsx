// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";
import { DashboardScreen } from "../src/features/dashboard/dashboard-screen.js";
import { endpoints } from "../src/api/client.js";
import { sessionReducer, notificationReducer } from "../src/app/store.js";

const profilePayload = {
  profile: {
    id: "u1",
    username: "anya",
    email: null,
    phone: null,
    status: "active",
    role: "player",
    language: "en",
    theme: "dark",
    avatarUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
  },
};

describe("dashboard screen", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(endpoints, "profile").mockResolvedValue(profilePayload as never);
    vi.spyOn(endpoints, "balance").mockResolvedValue({ balance: "100", currency: "credits" } as never);
    vi.spyOn(endpoints, "vipStatus").mockResolvedValue({
      tier: { id: 1, name: "Bronze", level: 1 },
      nextTier: null,
      totalWagered: "0",
      percentToNext: 0,
      wageredToNext: "0",
      rakebackAccrued: "0",
      loyaltyCoins: "0",
    } as never);
    vi.spyOn(endpoints, "historyBets").mockResolvedValue({ items: [] } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the welcome, account overview and feature cards from the registry", async () => {
    const store = configureStore({ reducer: { session: sessionReducer, notification: notificationReducer } });
    render(
      <Provider store={store}>
        <MemoryRouter>
          <DashboardScreen />
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText(/Welcome/)).toBeTruthy();
    expect(screen.getByText("anya")).toBeTruthy();
    expect(screen.getByText("Crash")).toBeTruthy();
    expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Notifications").length).toBeGreaterThan(0);
    expect(screen.getByText(/of \d+ features/)).toBeTruthy();
  });
});
