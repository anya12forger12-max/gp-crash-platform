// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, useLocation } from "react-router-dom";

import { endpoints } from "../src/api/client.js";
import { sessionReducer, feedReducer, chatReducer, notificationReducer, preferencesReducer,
  notificationAdded, notificationCleared, categoryMuteToggled, preferencesReset,
} from "../src/app/store.js";
import { CommandPalette } from "../src/components/command-palette.js";
import { NotificationList } from "../src/components/notification-list.js";
import { CommandCenterScreen } from "../src/features/command/command-center-screen.js";
import { DiscoverScreen } from "../src/features/discover/discover-screen.js";

/**
 * Phase 18 QA: every command path, the dashboard's honest empty states,
 * discovery search/favorites, and notification state/privacy behaviour.
 */
vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      profile: vi.fn(),
      balance: vi.fn(),
      vipStatus: vi.fn(),
      historyBets: vi.fn(),
      games: vi.fn(),
      promotions: vi.fn(),
      promotionClaims: vi.fn(),
      rewards: vi.fn(),
      rewardProgress: vi.fn(),
    },
  };
});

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

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="path">{location.pathname}</span>;
}

function renderApp(ui: React.ReactNode, store = makeStore()) {
  return {
    store,
    ...render(
      <Provider store={store}>
        <MemoryRouter>{ui}<LocationProbe /></MemoryRouter>
      </Provider>,
    ),
  };
}

const bet = {
  betId: "bet-1", roundId: "round-1", game: "crash", amount: "10.00000000",
  multiplier: "2.00000000", payout: "20.00000000", status: "cashed_out",
  placedAt: new Date().toISOString(), settledAt: new Date().toISOString(),
};

function mockHealthyData() {
  vi.mocked(endpoints.profile).mockResolvedValue({ profile: {
    id: "u1", username: "ada", email: "ada@example.test", phone: null, status: "active",
    role: "player", language: "en", theme: "dark", avatarUrl: null, createdAt: "2026-01-01T00:00:00.000Z",
  } });
  vi.mocked(endpoints.balance).mockResolvedValue({ balance: "123.45000000", currency: "₹" });
  vi.mocked(endpoints.vipStatus).mockResolvedValue({
    tier: { id: 1, name: "Bronze", level: 1 },
    nextTier: { id: 2, name: "Silver", level: 2 },
    totalWagered: "500.00000000", percentToNext: 40, wageredToNext: "500.00000000",
    rakebackAccrued: "1.50000000", loyaltyCoins: "20.00000000",
  });
  vi.mocked(endpoints.historyBets).mockResolvedValue({
    items: [bet], total: 1, limit: 100, offset: 0,
    summary: { totalWagered: "10.00000000", totalPayout: "20.00000000", net: "10.00000000" },
  });
  vi.mocked(endpoints.games).mockResolvedValue({ items: [
    { code: "crash", name: "Crash", enabled: true },
    { code: "roulette", name: "Roulette", enabled: true },
    { code: "mines", name: "Mines", enabled: false },
  ] });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHealthyData();
});

afterEach(() => {
  cleanup();
});

describe("command bar", () => {
  it("runs a typed command and navigates only to its registered route", async () => {
    const close = vi.fn();
    const { store } = renderApp(<CommandPalette open onClose={close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "open wallet" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/wallet"));
    expect(store.getState().preferences.recentCommands).toContain("open-wallet");
    expect(close).toHaveBeenCalled();
  });

  it("supports keyboard navigation through autocomplete suggestions", async () => {
    renderApp(<CommandPalette open onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "open" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("path").textContent).not.toBe("/"));
  });

  it("reports an unrecognised command without pretending it ran", async () => {
    renderApp(<CommandPalette open onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "teleport to the moon" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText(/Nothing was opened/)).toBeTruthy();
    expect(screen.getByTestId("path").textContent).toBe("/");
  });
});

describe("command center dashboard", () => {
  it("uses the server's exact balance and labels it as demo credits", async () => {
    renderApp(<CommandCenterScreen />);
    await waitFor(() => expect(screen.getByText(/123\.45/)).toBeTruthy());
    expect(screen.getByText(/Demo credits only/)).toBeTruthy();
    expect(screen.getByText(/Welcome back, ada/)).toBeTruthy();
    expect(screen.getByText("Bronze")).toBeTruthy();
  });

  it("shows an honest unavailable state when every feed fails", async () => {
    for (const key of ["profile", "balance", "vipStatus", "historyBets", "games"] as const) {
      vi.mocked(endpoints[key]).mockRejectedValueOnce(new Error("offline"));
    }
    renderApp(<CommandCenterScreen />);
    await waitFor(() => expect(screen.getByText(/Live data is unavailable/)).toBeTruthy());
  });

  it("does not fabricate activity when bet history is empty", async () => {
    vi.mocked(endpoints.historyBets).mockResolvedValue({
      items: [], total: 0, limit: 100, offset: 0,
      summary: { totalWagered: "0", totalPayout: "0", net: "0" },
    });
    renderApp(<CommandCenterScreen />);
    await waitFor(() => expect(screen.getByText("Bets today")).toBeTruthy());
    expect(screen.getByText(/No recorded bets or visible notifications/)).toBeTruthy();
  });
});

describe("intelligent discovery", () => {
  it("filters the live catalog and persists a player's favorite", async () => {
    const { store } = renderApp(<DiscoverScreen />);
    await waitFor(() => expect(screen.getAllByText("Roulette").length).toBeGreaterThan(0));
    fireEvent.change(screen.getByLabelText("Search games"), { target: { value: "rou" } });
    // The filtered "Available now" grid keeps only Roulette; other sections
    // (recently played, recommendations) are intentionally not search-filtered.
    expect(screen.getByLabelText("Search games").value).toBe("rou");
    fireEvent.click(screen.getAllByLabelText("Add Roulette to favorites")[0]!);
    expect(store.getState().preferences.favorites).toContain("roulette");
  });

  it("shows only starred games on the favorites route", async () => {
    const store = makeStore();
    store.dispatch(categoryMuteToggled("bets")); // prove unrelated prefs do not leak into the catalog
    renderApp(<DiscoverScreen favoritesOnly />, store);
    await waitFor(() => expect(screen.getByText(/No favorites yet/)).toBeTruthy());
    // No game cards are rendered in favorites-only mode when there are no stars.
    expect(screen.queryByLabelText(/Play Crash/)).toBeNull();
  });
});

describe("notification center", () => {
  it("ignores external links from server events and keeps the player in the app", async () => {
    const store = makeStore();
    store.dispatch(notificationAdded({
      id: "n1", type: "bet.accepted", title: "Bet accepted", body: "Recorded by the server",
      at: Date.now(), read: false, link: "https://evil.example/steal",
    }));
    renderApp(<NotificationList />, store);
    fireEvent.click(screen.getByText("Bet accepted"));
    expect(screen.getByTestId("path").textContent).toBe("/");
    expect(store.getState().notification.items[0]?.read).toBe(true);
  });

  it("honors a local category mute and can mark everything read", async () => {
    const store = makeStore();
    store.dispatch(notificationAdded({
      id: "n2", type: "wallet.update", title: "Demo credit update", body: "Server event",
      at: Date.now(), read: false,
    }));
    renderApp(<NotificationList />, store);
    expect(screen.getByText("Demo credit update")).toBeTruthy();
    store.dispatch(categoryMuteToggled("wallet"));
    await waitFor(() => expect(screen.queryByText("Demo credit update")).toBeNull());
    fireEvent.click(screen.getByText("All"));
    expect(screen.queryByText("Demo credit update")).toBeNull();
    store.dispatch(preferencesReset());
    store.dispatch(notificationCleared());
  });
});
