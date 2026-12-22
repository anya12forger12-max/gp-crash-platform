// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { BlackjackScreen } from "../src/features/blackjack/blackjack-screen.js";
import {
  endpoints,
  ApiError,
  type BlackjackActionResult,
  type BlackjackDealResult,
  type BlackjackHand,
} from "../src/api/client.js";
import { sessionReducer, sessionEstablished } from "../src/app/store.js";

/**
 * The player blackjack room.
 *
 * The rules and the money path are tested against the service. This file pins the
 * client half of the one thing that makes blackjack different from roulette: the
 * hand lives between requests. The screen must send a deal, then act on the hand
 * id the service returned, render only the service's totals, keep the hole card
 * hidden until settlement, and never turn a failed payout into a celebration.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      dealBlackjack: vi.fn(),
      blackjackHit: vi.fn(),
      blackjackStand: vi.fn(),
      blackjackHand: vi.fn(),
    },
  };
});

let keySeq = 0;
vi.mock("../src/realtime/socket.js", async () => {
  const actual = await vi.importActual<typeof import("../src/realtime/socket.js")>(
    "../src/realtime/socket.js",
  );
  return { ...actual, newIdempotencyKey: () => `bj-key-${++keySeq}` };
});

const dealMock = endpoints.dealBlackjack as unknown as ReturnType<typeof vi.fn>;
const hitMock = endpoints.blackjackHit as unknown as ReturnType<typeof vi.fn>;
const standMock = endpoints.blackjackStand as unknown as ReturnType<typeof vi.fn>;

const FULL_SEED_HASH = "ab".repeat(32);

function hand(over: Partial<BlackjackHand> = {}): BlackjackHand {
  return {
    id: "hand-1",
    betId: "bet-1",
    amount: "10.00000000",
    status: "player_turn",
    playerCards: [
      { rank: "10", suit: "♠", value: 10 },
      { rank: "7", suit: "♥", value: 7 },
    ],
    dealerCards: [{ rank: "9", suit: "♣", value: 9 }, { hidden: true }],
    playerTotal: 17,
    playerSoft: false,
    dealerTotal: 9,
    dealerSoft: false,
    result: null,
    multiplier: null,
    payout: "0.00000000",
    payoutDelivered: false,
    serverSeedHash: FULL_SEED_HASH,
    clientSeed: "changeme",
    nonce: 1,
    settledAt: null,
    createdAt: "2026-11-07T00:00:00.000Z",
    ...over,
  };
}

function dealResult(over: Partial<BlackjackDealResult> = {}): BlackjackDealResult {
  return {
    hand: hand(),
    balance: "990.00000000",
    replay: false,
    ...over,
  };
}

function settled(
  result: "won" | "lost" | "push",
  over: Partial<BlackjackHand> = {},
): BlackjackActionResult {
  const won = result === "won";
  const dealt = hand({
    status: "settled",
    dealerCards: [
      { rank: "9", suit: "♣", value: 9 },
      { rank: "9", suit: "♦", value: 9 },
    ],
    dealerTotal: 18,
    result,
    multiplier: won ? "2.00000000" : result === "push" ? "1.00000000" : "0.00000000",
    payout: won ? "20.00000000" : result === "push" ? "10.00000000" : "0.00000000",
    payoutDelivered: true,
    settledAt: "2026-11-07T00:00:05.000Z",
    ...over,
  });
  return {
    hand: dealt,
    outcome: {
      status: result,
      multiplier: dealt.multiplier ?? "0",
      payout: dealt.payout,
      detail: {
        playerTotal: dealt.playerTotal,
        dealerTotal: dealt.dealerTotal,
        playerCards: [],
        dealerCards: [],
      },
    },
    balance: won ? "1010.00000000" : result === "push" ? "1000.00000000" : null,
    payoutDelivered: dealt.payoutDelivered,
    replay: false,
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
  const ui = render(
    <Provider store={store}>
      <MemoryRouter>
        <BlackjackScreen />
      </MemoryRouter>
    </Provider>,
  );
  return { store, ...ui };
}

async function deal(): Promise<void> {
  fireEvent.click(screen.getByTestId("deal"));
  await waitFor(() => expect(dealMock).toHaveBeenCalled());
}

beforeEach(() => {
  vi.clearAllMocks();
  keySeq = 0;
  dealMock.mockResolvedValue(dealResult());
  hitMock.mockResolvedValue({
    hand: hand({
      playerCards: [
        { rank: "10", suit: "♠", value: 10 },
        { rank: "7", suit: "♥", value: 7 },
        { rank: "3", suit: "♦", value: 3 },
      ],
      playerTotal: 20,
    }),
    balance: null,
    replay: false,
  });
  standMock.mockResolvedValue(settled("won"));
});

afterEach(() => cleanup());

describe("dealing a hand", () => {
  it("sends the stake, the authenticated player and an idempotency key", async () => {
    renderPage();
    await deal();

    expect(dealMock).toHaveBeenCalledWith({
      userId: "user-1",
      amount: "10",
      idempotencyKey: "bj-key-1",
    });
  });

  it("shows the service's totals and leaves the dealer's hole card hidden", async () => {
    renderPage();
    await deal();

    expect(await screen.findByTestId("player-total")).toHaveProperty("textContent", "You 17");
    // only the up-card counts while the hole card is down
    expect(screen.getByTestId("dealer-total")).toHaveProperty("textContent", "Dealer shows 9");
    expect(screen.getByTestId("dealer-card-1").textContent).toBe("🂠");
    expect(screen.getByTestId("dealer-card-0").textContent).toContain("9");
    expect(screen.queryByTestId("result")).toBeNull();
    expect(screen.getByTestId("hit")).toBeTruthy();
    expect(screen.getByTestId("stand")).toBeTruthy();
  });

  it("mirrors the wallet balance the service returned", async () => {
    const { store } = renderPage();
    await deal();
    expect(store.getState().session.balance).toBe("990.00000000");
  });

  it("surfaces a refusal verbatim instead of claiming a hand was dealt", async () => {
    dealMock.mockRejectedValue(
      new ApiError(422, "INSUFFICIENT_FUNDS", "not enough balance for that stake"),
    );
    renderPage();
    fireEvent.click(screen.getByTestId("deal"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/not enough balance/i);
    expect(screen.queryByTestId("hit")).toBeNull();
    expect(screen.getByTestId("dealer-total").textContent).toBe("—");
  });

  it("reuses the same deal key after a failed request so a debited stake is replayed", async () => {
    dealMock
      .mockRejectedValueOnce(new ApiError(503, "SERVICE_UNAVAILABLE", "try again"))
      .mockResolvedValueOnce(dealResult());
    renderPage();

    fireEvent.click(screen.getByTestId("deal"));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByTestId("deal"));
    await waitFor(() => expect(dealMock).toHaveBeenCalledTimes(2));

    expect(dealMock.mock.calls[0]![0].idempotencyKey).toBe("bj-key-1");
    expect(dealMock.mock.calls[1]![0].idempotencyKey).toBe("bj-key-1");
  });
});

describe("playing a hand", () => {
  it("hits the hand the service dealt and renders the new total", async () => {
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("hit"));

    await waitFor(() => expect(hitMock).toHaveBeenCalledWith("hand-1"));
    expect(await screen.findByTestId("player-total")).toHaveProperty("textContent", "You 20");
    // the hand is still live, so the action buttons remain
    expect(screen.getByTestId("hit")).toBeTruthy();
    expect(screen.queryByTestId("result")).toBeNull();
  });

  it("stands and shows a win with the payout the service reported", async () => {
    const { store } = renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("stand"));

    await waitFor(() => expect(standMock).toHaveBeenCalledWith("hand-1"));
    const result = await screen.findByTestId("result");
    expect(result.textContent).toMatch(/You won/i);
    expect(result.textContent).toMatch(/20/);
    // the dealer's cards are revealed only once the hand is settled
    expect(screen.getByTestId("dealer-card-1").textContent).not.toBe("🂠");
    expect(store.getState().session.balance).toBe("1010.00000000");
  });

  it("calls a tie a push and does not show it as a win", async () => {
    standMock.mockResolvedValue(settled("push"));
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("stand"));

    const result = await screen.findByTestId("result");
    expect(result.textContent).toMatch(/Push/i);
    expect(result.textContent).toMatch(/stake was returned/i);
    expect(result.textContent).not.toMatch(/You won/i);
  });

  it("shows a loss as a loss", async () => {
    standMock.mockResolvedValue(settled("lost"));
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("stand"));

    const result = await screen.findByTestId("result");
    expect(result.textContent).toMatch(/Dealer wins/i);
  });

  it("does not celebrate a win whose payout never reached the wallet", async () => {
    standMock.mockResolvedValue(
      settled("won", { payoutDelivered: false, payout: "0.00000000" }),
    );
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("stand"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/payout did not reach your wallet/i);
  });

  it("surfaces a refused action and keeps the hand on the table", async () => {
    hitMock.mockRejectedValue(
      new ApiError(422, "BET_WINDOW_CLOSED", "hand is already settled"),
    );
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("hit"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/already settled/i);
    expect(screen.getByTestId("player-cards")).toBeTruthy();
  });
});

describe("starting another hand", () => {
  it("clears the table and deals the next hand with a fresh key", async () => {
    renderPage();
    await deal();
    fireEvent.click(screen.getByTestId("stand"));
    await screen.findByTestId("result");

    fireEvent.click(screen.getByTestId("new-hand"));
    expect(screen.queryByTestId("result")).toBeNull();
    expect(screen.getByTestId("dealer-total").textContent).toBe("—");

    await waitFor(() => expect(dealMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("deal"));
    await waitFor(() => expect(dealMock).toHaveBeenCalledTimes(2));
    expect(dealMock.mock.calls[0]![0].idempotencyKey).toBe("bj-key-1");
    expect(dealMock.mock.calls[1]![0].idempotencyKey).toBe("bj-key-2");
  });
});

describe("blackjack game guide", () => {
  it("opens from a visible Rules button and explains the hand", () => {
    renderPage();
    const button = screen.getByTestId("game-guide-open");
    expect(button.textContent).toBe("? Rules");
    expect(button.getAttribute("aria-label")).toBe("How to play Blackjack");
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: /how to play blackjack/i })).toBeTruthy();
    expect(screen.getByTestId("guide-how-to-play").textContent).toMatch(/hole card/i);
    expect(screen.getByTestId("guide-rules").textContent).toMatch(/soft 17/i);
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
