// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { PokerScreen } from "../src/features/poker/poker-screen.js";
import {
  endpoints,
  ApiError,
  type PokerTableData,
  type PokerTableSnapshot,
} from "../src/api/client.js";
import { sessionReducer, sessionEstablished } from "../src/app/store.js";

/**
 * The player poker table.
 *
 * The rules, the money and the privacy of hole cards are tested against the
 * service. This file pins the client half: the screen renders the snapshot the
 * service returned and nothing else, sends a decision only when the service
 * says it is this seat's turn, carries the authenticated id on every mutation,
 * and treats a refusal as a refusal rather than as progress.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      pokerTable: vi.fn(),
      pokerJoin: vi.fn(),
      pokerLeave: vi.fn(),
      pokerDeal: vi.fn(),
      pokerAct: vi.fn(),
    },
  };
});

const tableMock = endpoints.pokerTable as unknown as ReturnType<typeof vi.fn>;
const joinMock = endpoints.pokerJoin as unknown as ReturnType<typeof vi.fn>;
const dealMock = endpoints.pokerDeal as unknown as ReturnType<typeof vi.fn>;
const actMock = endpoints.pokerAct as unknown as ReturnType<typeof vi.fn>;

const ME = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

function snapshot(over: Partial<PokerTableSnapshot> = {}): PokerTableSnapshot {
  return {
    status: "waiting",
    round: -1,
    roundName: null,
    handNo: 0,
    potChips: 0,
    community: [],
    toAct: null,
    seats: [],
    result: null,
    ...over,
  };
}

function table(over: Partial<PokerTableData> = {}): PokerTableData {
  return {
    tableId: "table-1",
    installment: "10.00000000",
    potAmount: "0.00000000",
    settled: false,
    view: snapshot(),
    replay: false,
    ...over,
  };
}

function renderPage() {
  const store = configureStore({ reducer: { session: sessionReducer } });
  store.dispatch(
    sessionEstablished({
      user: { id: ME, username: "player", role: "player" },
      accessToken: "token",
    }),
  );
  const ui = render(
    <Provider store={store}>
      <MemoryRouter>
        <PokerScreen />
      </MemoryRouter>
    </Provider>,
  );
  return { store, ...ui };
}

beforeEach(() => {
  vi.clearAllMocks();
  tableMock.mockResolvedValue(table());
  joinMock.mockResolvedValue(
    table({
      view: snapshot({
        seats: [
          { userId: ME, folded: false, posts: 0, holeCards: null },
          { userId: OTHER, folded: false, posts: 0, holeCards: null },
        ],
      }),
    }),
  );
  dealMock.mockResolvedValue(
    table({
      view: snapshot({
        status: "playing",
        handNo: 1,
        toAct: ME,
        seats: [
          { userId: ME, folded: false, posts: 0, holeCards: [0, 5] },
          { userId: OTHER, folded: false, posts: 0, holeCards: null },
        ],
      }),
    }),
  );
  actMock.mockResolvedValue(
    table({
      balance: "990.00000000",
      potAmount: "10.00000000",
      view: snapshot({
        status: "playing",
        round: 0,
        roundName: "pre_flop",
        handNo: 1,
        potChips: 1,
        toAct: OTHER,
        seats: [
          { userId: ME, folded: false, posts: 1, holeCards: [0, 5] },
          { userId: OTHER, folded: false, posts: 0, holeCards: null },
        ],
      }),
    }),
  );
});

afterEach(() => cleanup());

describe("seating", () => {
  it("reads the table on mount and offers a seat to an unseated player", async () => {
    renderPage();

    expect(await screen.findByTestId("table")).toBeTruthy();
    expect(tableMock).toHaveBeenCalled();
    expect(screen.getByTestId("seats").textContent).toContain("No players seated");
    expect(screen.getByTestId("join")).toBeTruthy();
    expect(screen.queryByTestId("deal")).toBeNull();
  });

  it("sends the authenticated player's id when joining", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));

    await waitFor(() => expect(joinMock).toHaveBeenCalledWith(ME));
    // seated: the seat is the caller's own, so the deal is now on offer
    expect(await screen.findByTestId("deal")).toBeTruthy();
    expect(screen.queryByTestId("join")).toBeNull();
  });

  it("surfaces a refusal verbatim instead of claiming a seat", async () => {
    joinMock.mockRejectedValue(
      new ApiError(409, "HAND_IN_PROGRESS", "a hand is already in progress"),
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/a hand is already in progress/i);
    expect(screen.getByTestId("join")).toBeTruthy();
  });
});

describe("playing a hand", () => {
  it("shows only your own hole cards and the dealer's backs for everyone else", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));
    fireEvent.click(await screen.findByTestId("deal"));

    await waitFor(() => expect(dealMock).toHaveBeenCalled());
    expect(await screen.findByTestId("seat-0-card-0")).toBeTruthy();
    expect(screen.getByTestId("seat-0-card-1")).toBeTruthy();
    // the other seat's cards are not in this view at all
    expect(screen.queryByTestId("seat-1-card-0")).toBeNull();
    expect(screen.getByTestId("seat-1-back")).toBeTruthy();
    // the service says whose turn it is; the screen renders it, it does not infer it
    expect(screen.getByTestId("to-act")).toBeTruthy();
    expect(screen.getByTestId("post")).toBeTruthy();
    expect(screen.getByTestId("fold")).toBeTruthy();
  });

  it("sends one decision with the caller's id and mirrors the returned balance", async () => {
    const { store } = renderPage();
    fireEvent.click(await screen.findByTestId("join"));
    fireEvent.click(await screen.findByTestId("deal"));
    fireEvent.click(await screen.findByTestId("post"));

    await waitFor(() => expect(actMock).toHaveBeenCalledWith(ME, "post"));
    expect(await screen.findByTestId("pot")).toHaveProperty(
      "textContent",
      expect.stringContaining("10.00000000"),
    );
    expect(store.getState().session.balance).toBe("990.00000000");
    // the turn moved to the other seat, so no decision is offered any more
    await waitFor(() => expect(screen.queryByTestId("post")).toBeNull());
  });

  it("does not offer a decision on someone else's turn", async () => {
    actMock.mockResolvedValue(
      table({
        view: snapshot({
          status: "playing",
          round: 0,
          roundName: "pre_flop",
          handNo: 1,
          potChips: 1,
          toAct: OTHER,
          seats: [
            { userId: ME, folded: false, posts: 1, holeCards: [0, 5] },
            { userId: OTHER, folded: false, posts: 1, holeCards: null },
          ],
        }),
      }),
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));
    fireEvent.click(await screen.findByTestId("deal"));
    fireEvent.click(await screen.findByTestId("post"));

    await waitFor(() => expect(actMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("fold")).toBeNull());
    expect(screen.queryByTestId("post")).toBeNull();
    expect(screen.getByTestId("waiting-turn")).toBeTruthy();
  });

  it("reports a refusal as a refusal, not as a folded hand", async () => {
    actMock.mockRejectedValue(new ApiError(422, "INSUFFICIENT_FUNDS", "not enough balance"));
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));
    fireEvent.click(await screen.findByTestId("deal"));
    fireEvent.click(await screen.findByTestId("post"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/not enough balance/i);
    // the decision is still on offer: nothing about the table changed
    expect(screen.getByTestId("post")).toBeTruthy();
  });
});

describe("between hands", () => {
  it("renders the service's result and notes a payout still in flight", async () => {
    dealMock.mockResolvedValue(
      table({
        settled: false,
        potAmount: "20.00000000",
        view: snapshot({
          status: "complete",
          handNo: 1,
          potChips: 2,
          seats: [
            { userId: OTHER, folded: false, posts: 2, holeCards: [1, 6] },
            { userId: ME, folded: true, posts: 2, holeCards: [0, 5] },
          ],
          result: [{ userId: OTHER, chips: 2 }],
        }),
      }),
    );
    renderPage();
    fireEvent.click(await screen.findByTestId("join"));
    fireEvent.click(await screen.findByTestId("deal"));

    const result = await screen.findByTestId("result");
    expect(result.textContent).toContain("Hand over");
    expect(screen.getByTestId("settling")).toBeTruthy();
    // the winner is someone else: no celebration is owed to this player
    expect(screen.queryByText("You won")).toBeNull();
  });
});

describe("poker game guide", () => {
  it("opens from a visible Rules button and explains the table", () => {
    renderPage();
    const button = screen.getByTestId("game-guide-open");
    expect(button.textContent).toBe("? Rules");
    expect(button.getAttribute("aria-label")).toBe("How to play Poker");
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: /how to play poker/i })).toBeTruthy();
    expect(screen.getByTestId("guide-how-to-play").textContent).toMatch(/private hole cards/i);
    expect(screen.getByTestId("guide-rules").textContent).toMatch(/split the pot/i);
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
