// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";

import { HomeScreen } from "../src/features/lobby/home-screen.js";
import {
  notificationAdded,
  notificationCleared,
  sessionCleared,
  sessionEstablished,
  store,
} from "../src/app/store.js";

/**
 * Phase 6 post-login dashboard. Every figure below comes from the same real
 * endpoints the lobby uses in production; the only stub is `fetch`, so a panel
 * that silently falls back to invented data fails this test.
 */
const envelope = (data: unknown) =>
  new Response(JSON.stringify({ request_id: "req-1", success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function payloadFor(url: string): unknown {
  if (url.includes("/v1/games")) {
    return {
      items: [
        { code: "crash", name: "Crash", enabled: true },
        { code: "mines", name: "Mines", enabled: true },
      ],
    };
  }
  if (url.includes("/v1/wallet/balance")) {
    return { balance: "123.45000000", currency: "₹" };
  }
  if (url.includes("/v1/vip/status")) {
    return {
      tier: { id: 2, name: "Silver", level: 2 },
      nextTier: { id: 3, name: "Gold", level: 3 },
      totalWagered: "1000.00000000",
      percentToNext: 42,
      wageredToNext: "500.00000000",
      rakebackAccrued: "12.34000000",
      loyaltyCoins: "78",
    };
  }
  if (url.includes("/v1/history/bets?")) {
    const query = new URL(url, "http://localhost").searchParams;
    const summary = { totalWagered: "15", totalPayout: "33", net: "18" };
    if (query.has("from")) {
      return {
        items: [
          {
            betId: "today-1", roundId: "round-1", game: "crash", amount: "10",
            payout: "25", status: "cashed_out", placedAt: new Date().toISOString(),
          },
        ],
        total: 1, limit: 100, offset: 0, summary,
      };
    }
    return {
      items: [
        {
          betId: "recent-1", roundId: "round-2", game: "mines", amount: "5",
          payout: "8", status: "cashed_out", placedAt: new Date(Date.now() - 3_600_000).toISOString(),
        },
        {
          betId: "recent-2", roundId: "round-3", game: "crash", amount: "10",
          payout: "25", status: "cashed_out", placedAt: new Date(Date.now() - 7_200_000).toISOString(),
        },
      ],
      total: 2, limit: 100, offset: 0, summary,
    };
  }
  if (url.includes("/v1/leaderboard")) {
    return { period: "daily", entries: [] };
  }
  return {};
}

beforeEach(() => {
  store.dispatch(sessionCleared());
  store.dispatch(notificationCleared());
  store.dispatch(
    sessionEstablished({
      user: {
        id: "user-1",
        fullName: "Neon Player",
        username: "neonplayer",
        email: "player@example.test",
        emailVerifiedAt: new Date().toISOString(),
        role: "player",
        vipTier: "Silver",
      },
      accessToken: "access",
      refreshToken: "refresh",
    }),
  );
  store.dispatch(
    notificationAdded({
      id: "notice-1",
      type: "system",
      title: "Welcome to the empire",
      body: "Your identity is confirmed.",
      at: Date.now(),
      read: false,
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => envelope(payloadFor(String(url)))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("post-login dashboard", () => {
  it("greets the real player and exposes the profile and demo credits", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <HomeScreen />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getAllByText("Neon Player").length).toBeGreaterThan(0);
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByRole("button", { name: /profile/i })).toBeTruthy();
    expect(screen.getByText("Demo credits")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("123.45000000")).toBeTruthy());
  });

  it("shows recent games and rewards from the player's own records", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <HomeScreen />
        </MemoryRouter>
      </Provider>,
    );

    expect((await screen.findAllByText("Mines")).length).toBeGreaterThan(0);
    expect(screen.getByText("Recent games")).toBeTruthy();
    expect(screen.getByText("Rewards")).toBeTruthy();
    expect(screen.getByText("Rakeback accrued")).toBeTruthy();
    expect(screen.getByText("Loyalty coins")).toBeTruthy();
    expect(screen.getByText("78")).toBeTruthy();
    expect(screen.getByText("Next tier: Gold")).toBeTruthy();
  });

  it("surfaces unread notifications without marking them read on the lobby", async () => {
    render(
      <Provider store={store}>
        <MemoryRouter>
          <HomeScreen />
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText("Welcome to the empire")).toBeTruthy();
    expect(screen.getByText("1 new")).toBeTruthy();
    expect(store.getState().notification.unreadCount).toBe(1);
    expect(screen.getByRole("button", { name: /view all notifications/i })).toBeTruthy();
  });
});
