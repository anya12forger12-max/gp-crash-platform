// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { RouletteScreen } from "../src/features/roulette/roulette-screen.js";
import { endpoints, ApiError, type InstantBetResult } from "../src/api/client.js";
import { sessionReducer, sessionEstablished } from "../src/app/store.js";

/**
 * The player roulette room.
 *
 * The roulette engine, the settlement route and the `games` row all existed, and
 * the lobby already linked to a room for every non-crash game — but nothing served
 * `/games/roulette`, so the tile bounced home. These tests pin the client half:
 * a wager reaches the service, the result the service reports is what is shown,
 * a refusal is surfaced verbatim, and a payout that never moved is not celebrated.
 */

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
  return { ...actual, newIdempotencyKey: () => "bet-roulette-test-0001" };
});

const placeInstantBet = endpoints.placeInstantBet as unknown as ReturnType<typeof vi.fn>;

function result(over: Partial<InstantBetResult> = {}): InstantBetResult {
  return {
    bet: {
      id: "bet-1",
      userId: "user-1",
      roundId: "round-1",
      gameId: 3,
      amount: "10.00000000",
      autoCashout: null,
      cashoutMultiplier: "35.64000000",
      payout: "356.40000000",
      status: "cashed_out",
      clientSeed: "roulette-harness",
      nonce: "1",
      idempotencyKey: "bet-roulette-test-0001",
      settledAt: "2026-11-06T00:00:00.000Z",
      createdAt: "2026-11-06T00:00:00.000Z",
    },
    outcome: {
      status: "won",
      multiplier: "35.64000000",
      payout: "356.40000000",
      detail: { outcome: 17 },
    },
    balance: "1090.00000000",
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
        <RouletteScreen />
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  placeInstantBet.mockResolvedValue(result());
});

afterEach(() => cleanup());

describe("playing roulette", () => {
  it("sends the selected straight bet, the stake and an idempotency key", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("cell-17"));
    fireEvent.click(screen.getByTestId("spin"));

    await waitFor(() => expect(placeInstantBet).toHaveBeenCalled());
    expect(placeInstantBet).toHaveBeenCalledWith("roulette", {
      userId: "user-1",
      amount: "10",
      idempotencyKey: "bet-roulette-test-0001",
      bet: { kind: "straight", number: 17 },
    });
  });

  it("shows the number the service drew, not one derived locally", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("cell-17"));
    fireEvent.click(screen.getByTestId("spin"));

    expect(await screen.findByTestId("drawn-number")).toHaveProperty("textContent", "17");
    expect(screen.getByTestId("result").textContent).toMatch(/You won/i);
  });

  it("sends an outside bet without a number", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("outside-red-"));
    fireEvent.click(screen.getByTestId("spin"));

    await waitFor(() => expect(placeInstantBet).toHaveBeenCalled());
    expect(placeInstantBet.mock.calls[0]![1].bet).toEqual({ kind: "red" });
  });

  it("surfaces a service refusal verbatim instead of claiming the spin happened", async () => {
    placeInstantBet.mockRejectedValue(
      new ApiError(422, "INSUFFICIENT_FUNDS", "not enough balance for that stake"),
    );
    renderPage();
    fireEvent.click(screen.getByTestId("outside-red-"));
    fireEvent.click(screen.getByTestId("spin"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/not enough balance/i);
    expect(screen.queryByTestId("result")).toBeNull();
  });

  it("does not celebrate a win whose payout never reached the wallet", async () => {
    placeInstantBet.mockResolvedValue(
      result({
        payoutDelivered: false,
        outcome: { status: "won", multiplier: "35.64", payout: "0.00000000", detail: { outcome: 17 } },
      }),
    );
    renderPage();
    fireEvent.click(screen.getByTestId("cell-17"));
    fireEvent.click(screen.getByTestId("spin"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/payout did not reach your wallet/i);
  });

  it("cannot spin with no bet selected", async () => {
    renderPage();
    const spin = screen.getByTestId("spin") as HTMLButtonElement;
    expect(spin.disabled).toBe(true);
    fireEvent.click(spin);
    expect(placeInstantBet).not.toHaveBeenCalled();
  });
});

describe("roulette game guide", () => {
  it("opens from a visible Rules button and explains the wheel", () => {
    renderPage();
    const button = screen.getByTestId("game-guide-open");
    expect(button.textContent).toBe("? Rules");
    expect(button.getAttribute("aria-label")).toBe("How to play Roulette");
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: /how to play roulette/i })).toBeTruthy();
    expect(screen.getByTestId("guide-how-to-play").textContent).toMatch(/straight number/i);
    expect(screen.getByTestId("guide-rules").textContent).toMatch(/columns are interleaved/i);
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
