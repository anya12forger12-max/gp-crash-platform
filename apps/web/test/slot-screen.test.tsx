// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { SlotScreen } from "../src/features/slot/slot-screen.js";
import { endpoints, type InstantBetResult } from "../src/api/client.js";
import { sessionReducer, sessionEstablished } from "../src/app/store.js";

/** The player reel-slot room: one request spins, settles and reports the result. */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      placeInstantBet: vi.fn(),
    },
  };
});

vi.mock("../src/realtime/socket.js", async () => {
  const actual = await vi.importActual<typeof import("../src/realtime/socket.js")>(
    "../src/realtime/socket.js",
  );
  return { ...actual, newIdempotencyKey: () => "bet-slot-test-0001" };
});

const placeInstantBet = endpoints.placeInstantBet as unknown as ReturnType<typeof vi.fn>;

function result(over: Partial<InstantBetResult> = {}): InstantBetResult {
  return {
    bet: {
      id: "bet-1",
      userId: "user-1",
      roundId: "round-1",
      gameId: 2,
      amount: "10.00000000",
      autoCashout: null,
      cashoutMultiplier: null,
      payout: "0.00000000",
      status: "lost",
      clientSeed: "slot-harness",
      nonce: "1",
      idempotencyKey: "bet-slot-test-0001",
      settledAt: "2026-11-06T00:00:00.000Z",
      createdAt: "2026-11-06T00:00:00.000Z",
    },
    outcome: {
      status: "lost",
      multiplier: "0",
      payout: "0.00000000",
      detail: { symbols: [0, 1, 2] },
    },
    balance: "990.00000000",
    payoutDelivered: true,
    ...over,
  };
}

function renderPage() {
  const store = configureStore({ reducer: { session: sessionReducer } });
  store.dispatch(
    sessionEstablished({
      user: { id: "user-1", username: "player", role: "player" },
      accessToken: "token",
    }),
  );
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <SlotScreen />
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  placeInstantBet.mockResolvedValue(result());
});

afterEach(() => cleanup());

describe("slot game guide", () => {
  it("opens from a visible Rules button and explains the spin", () => {
    renderPage();
    const button = screen.getByTestId("game-guide-open");
    expect(button.textContent).toBe("? Rules");
    expect(button.getAttribute("aria-label")).toBe("How to play Reel Slots");
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: /how to play reel slots/i })).toBeTruthy();
    expect(screen.getByTestId("guide-how-to-play").textContent).toMatch(/server-side reels/i);
    expect(screen.getByTestId("guide-rules").textContent).toMatch(/no timer and no cash-out/i);
    fireEvent.click(screen.getByTestId("guide-close-action"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes the guide on Escape", () => {
    renderPage();
    fireEvent.click(screen.getByTestId("game-guide-open"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
