// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { CrashScreen } from "../src/features/crash/crash-screen.js";
import { RealtimeContext, type RealtimeApi } from "../src/realtime/RealtimeProvider.js";
import { sessionReducer, roundSnapshot, roundCrashed } from "../src/app/store.js";
import { feedReducer } from "../src/realtime/feed-slice.js";
import { chatReducer } from "../src/realtime/chat-slice.js";
import type { BetResult } from "../src/realtime/RealtimeProvider.js";

/**
 * The crash screen, betting for real.
 *
 * This screen previously had no money path at all. "🚀 Place bet" set a local React
 * string, and "💰 Cash out ₹18.50" computed `amount * (elapsed + 1)` and painted the
 * result onto the canvas -- so it displayed a payout the server had never calculated
 * and the wallet had never paid, in floating point, which the project's own rules
 * forbid for money.
 *
 * The server side was complete the whole time: `bet:place`, `bet:cashout` and
 * `bet:cashout`'s acknowledgement were all typed in the socket layer and tested there.
 * What was missing was the link from the screen to the transport, which is what this
 * file covers.
 */

const api = vi.hoisted(() => ({
  connected: true,
  placeBet: vi.fn(),
  cashout: vi.fn(),
  cancel: vi.fn(),
  // Off by default so existing betting tests keep a null socket. Announcements
  // for the server's cash-out acknowledgement need the real event contract.
  useSocket: false,
  socketHandlers: new Map<string, Array<(payload: unknown) => void>>(),
}));

/**
 * PixiJS is stubbed because it needs a WebGL context that jsdom does not provide, and
 * because it is not what this file is about: the money path, the refusal messages and
 * the "never compute a payout locally" rule. Stubs are the right tool for the renderer
 * and the wrong tool for the wallet -- the wallet is asserted through the real
 * acknowledgement contract.
 */
vi.mock("../src/features/crash/canvas.js", () => {
  class StubRenderer {
    mount = async () => {};
    init = async () => {};
    destroy = () => {};
    unmount = () => {};
    roundWaiting = () => {};
    roundStart = () => {};
    tick = () => {};
    crash = () => {};
    cashout = () => {};
    pushBet = () => {};
    resize = () => {};
    onFrame = () => () => {};
    draw = () => {};
    tickEffects = () => {};
  }
  return { CrashRenderer: StubRenderer };
});

vi.mock("../src/realtime/socket.js", async () => {
  const actual = await vi.importActual<typeof import("../src/realtime/socket.js")>(
    "../src/realtime/socket.js",
  );
  return {
    ...actual,
    realtimeSocket: () => api.useSocket
      ? ({
          on: (event: string, handler: (payload: unknown) => void) => {
            const handlers = api.socketHandlers.get(event) ?? [];
            handlers.push(handler);
            api.socketHandlers.set(event, handlers);
          },
          off: (event: string, handler: (payload: unknown) => void) => {
            api.socketHandlers.set(
              event,
              (api.socketHandlers.get(event) ?? []).filter((existing) => existing !== handler),
            );
          },
        } as never)
      : null,
    newIdempotencyKey: () => "bet-test-key-0001",
  };
});

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      fairnessVerify: vi.fn(async (roundId: string) => ({
        roundId,
        game: "crash",
        serverSeed: "revealed-seed",
        clientSeed: "client-salt",
        nonce: 1,
        crashPoint: "2.40",
        verifiedAt: new Date().toISOString(),
      })),
    },
  };
});

function renderScreen() {
  const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
  store.dispatch(roundSnapshot({ roundId: "round-1", status: "waiting", serverSeedHash: "a".repeat(64) }));
  expect(store.getState().session.crash.status).toBe("waiting");
  const value: RealtimeApi = {
    connected: api.connected,
    placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
    cashout: api.cashout as unknown as RealtimeApi["cashout"],
    cancel: api.cancel as unknown as RealtimeApi["cancel"],
  };
  return render(
    <Provider store={store}>
      <RealtimeContext.Provider value={value}>
        <MemoryRouter>
          <CrashScreen />
        </MemoryRouter>
      </RealtimeContext.Provider>
    </Provider>,
  );
}

function createTestStore() {
  return configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
}

function renderWithStore(store: ReturnType<typeof createTestStore>, useSocket = false) {
  api.useSocket = useSocket;
  const value: RealtimeApi = {
    connected: api.connected,
    placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
    cashout: api.cashout as unknown as RealtimeApi["cashout"],
    cancel: api.cancel as unknown as RealtimeApi["cancel"],
  };
  return render(
    <Provider store={store}>
      <RealtimeContext.Provider value={value}>
        <MemoryRouter>
          <CrashScreen />
        </MemoryRouter>
      </RealtimeContext.Provider>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.connected = true;
  api.useSocket = false;
  api.socketHandlers.clear();
  api.placeBet.mockResolvedValue({ ok: true, betId: "bet-1" } as BetResult);
  api.cashout.mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

describe("placing a real bet", () => {
  it("sends the stake to the server as the exact string typed", async () => {
    renderScreen();
    const input = within(screen.getByTestId("stake-f")).getByRole("textbox", { name: /bet amount/i }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "25.50000000" } });
    fireEvent.click(screen.getByTestId("place-bet"));

    await waitFor(() => expect(api.placeBet).toHaveBeenCalled());
    const sent = api.placeBet.mock.calls[0]![0];
    // never through Number(): the project's rule is decimal strings, never floats
    expect(sent.amount).toBe("25.50000000");
    expect(sent.roundId).toBe("round-1");
  });

  it("sends an idempotency key so a retry cannot become a second bet", async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalled());
    expect(api.placeBet.mock.calls[0]![0].idempotencyKey).toBeTruthy();
  });

  it("shows the stake the server accepted, not a made-up multiplier", async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    expect(await screen.findByText(/Stake placed: 10/i)).toBeTruthy();
    // the old UI claimed "In flight at 1.00x", which was never anything
    expect(screen.queryByText(/In flight at/i)).toBeNull();
  });

  it("offers cash out for a real bet rather than computing a payout", async () => {
    const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
    store.dispatch(roundSnapshot({ roundId: "round-1", status: "waiting", serverSeedHash: "a".repeat(64) }));
    const value: RealtimeApi = {
      connected: true,
      placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
      cashout: api.cashout as unknown as RealtimeApi["cashout"],
      cancel: api.cancel as unknown as RealtimeApi["cancel"],
    };
    render(
      <Provider store={store}>
        <RealtimeContext.Provider value={value}>
          <MemoryRouter>
            <CrashScreen />
          </MemoryRouter>
        </RealtimeContext.Provider>
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("place-bet"));
    expect(await screen.findByTestId("cancel-bet")).toBeTruthy();
    store.dispatch(roundSnapshot({ roundId: "round-1", status: "running", startedAt: Date.now() }));
    const cashout = await screen.findByRole("button", { name: /cash out/i });
    // the button must not carry a rupee figure, because no payout exists yet
    expect(cashout.textContent ?? "").not.toMatch(/₹/);
    fireEvent.click(cashout);
    await waitFor(() => expect(api.cashout).toHaveBeenCalledWith("bet-1"));
  });

  it("clears a losing bet on the crash so the next round can be bet again", async () => {
    const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
    store.dispatch(roundSnapshot({ roundId: "round-1", status: "waiting", serverSeedHash: "a".repeat(64) }));
    const value: RealtimeApi = {
      connected: true,
      placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
      cashout: api.cashout as unknown as RealtimeApi["cashout"],
      cancel: api.cancel as unknown as RealtimeApi["cancel"],
    };
    render(
      <Provider store={store}>
        <RealtimeContext.Provider value={value}>
          <MemoryRouter>
            <CrashScreen />
          </MemoryRouter>
        </RealtimeContext.Provider>
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("place-bet"));
    await screen.findByTestId("cancel-bet");

    // The server emits no bet:lost frame; round:crash is the only signal that
    // an uncashed bet is gone. Without handling it the open bet never cleared,
    // "Cancel bet" stayed on screen and no further bet could be placed.
    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-1", crashPoint: 1.48 }));
    });
    act(() => {
      store.dispatch(roundSnapshot({ roundId: "round-2", status: "running" }));
    });

    const placeAgain = await screen.findByTestId("place-bet");
    expect(placeAgain.textContent).toMatch(/Bet next round/);
    expect((placeAgain as HTMLButtonElement).disabled).toBe(false);
  });

  it("queues a bet for the next round while the round is running", async () => {
    const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
    store.dispatch(roundSnapshot({ roundId: "round-1", status: "running", serverSeedHash: "a".repeat(64) }));
    const value: RealtimeApi = {
      connected: true,
      placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
      cashout: api.cashout as unknown as RealtimeApi["cashout"],
      cancel: api.cancel as unknown as RealtimeApi["cancel"],
    };
    render(
      <Provider store={store}>
        <RealtimeContext.Provider value={value}>
          <MemoryRouter>
            <CrashScreen />
          </MemoryRouter>
        </RealtimeContext.Provider>
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("place-bet"));
    expect(await screen.findByTestId("cancel-queued")).toBeTruthy();
    expect(api.placeBet).not.toHaveBeenCalled();
  });

  it("explains a responsible-gambling refusal instead of showing a generic error", async () => {
    api.placeBet.mockResolvedValue({
      ok: false,
      reason: "this account is self-excluded",
      code: "SELF_EXCLUDED",
    } as BetResult);

    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));

    const alert = await screen.findByTestId("bet-error");
    expect(alert.textContent).toMatch(/self-excluded/i);
    // and it points at the control that did it, because that is what a player needs
    expect(alert.textContent).toMatch(/play responsibly/i);
  });

  it("distinguishes a limit refusal from an exclusion refusal", async () => {
    api.placeBet.mockResolvedValue({
      ok: false,
      reason: "deposit limit",
      code: "DEPOSIT_LIMIT_EXCEEDED",
    } as BetResult);
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    expect((await screen.findByTestId("bet-error")).textContent).toMatch(/deposit limit/i);
  });

  it("does not claim success when the server does not answer", async () => {
    api.placeBet.mockResolvedValue({
      ok: false,
      reason: "the server did not answer in time; nothing was confirmed",
    } as BetResult);
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    const alert = await screen.findByTestId("bet-error");
    expect(alert.textContent).toMatch(/not confirmed|did not answer/i);
    expect(screen.queryByText(/Stake placed/i)).toBeNull();
  });

  it("will not offer a bet while disconnected", async () => {
    api.connected = false;
    renderScreen();
    expect(await screen.findByTestId("offline")).toBeTruthy();
    expect((screen.getByTestId("place-bet") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("recent round disclosure", () => {
  it("opens a detail sheet from a recent-round chip", async () => {
    const store = createTestStore();
    store.dispatch(roundSnapshot({ roundId: "round-1", status: "waiting", serverSeedHash: "published-hash" }));
    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-1", crashPoint: 2.4 }));
    });
    renderWithStore(store);

    const chip = await screen.findByTestId("recent-round-0");
    fireEvent.click(chip);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Round details")).toBeTruthy();
    expect(await screen.findByTestId("round-detail-commitment")).toBeTruthy();
    expect(screen.getByTestId("round-detail-commitment").textContent).toBe("published-hash");
  });
});

/**
 * The PDF's accessibility line asks for a live region announcing round state,
 * cash-out results and errors, "but not every tick". The ticker updates the
 * multiplier continuously, so the region must depend on transitions and server
 * acknowledgements only -- a region that re-rendered on every frame would make
 * the game unusable with a screen reader.
 */
describe("screen-reader announcements", () => {
  it("announces round transitions and repeats a state only when it changes", async () => {
    const store = createTestStore();
    store.dispatch(roundSnapshot({
      roundId: "round-a", status: "waiting", serverSeedHash: "a".repeat(64),
    }));
    renderWithStore(store);

    const region = await screen.findByTestId("crash-announcement");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toMatch(/betting is open for round round-a/i);

    act(() => {
      store.dispatch(roundSnapshot({
        roundId: "round-a", status: "running", startedAt: Date.now(), multiplier: 1.02,
      }));
    });
    expect(region.textContent).toMatch(/round round-a has started/i);
    const afterStart = region.textContent;

    // Two ticker updates: the visible multiplier changes, the live region must not.
    act(() => {
      store.dispatch(roundSnapshot({
        roundId: "round-a", status: "running", startedAt: Date.now(), multiplier: 1.27,
      }));
    });
    expect(region.textContent).toBe(afterStart);

    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-a", crashPoint: 1.48 }));
    });
    expect(region.textContent).toMatch(/crashed at 1\.48×/i);
  });

  it("announces the payout from the server's cash-out acknowledgement", async () => {
    const store = createTestStore();
    store.dispatch(roundSnapshot({
      roundId: "round-a", status: "waiting", serverSeedHash: "a".repeat(64),
    }));
    renderWithStore(store, true);

    await waitFor(() => expect(api.socketHandlers.has("bet:cashed_out")).toBe(true));
    const handlers = api.socketHandlers.get("bet:cashed_out") ?? [];
    expect(handlers.length).toBe(1);
    act(() => {
      handlers[0]!({ betId: "bet-1", payout: "23.50000000", balance: "123.00000000" });
    });

    await waitFor(() =>
      expect(screen.getByTestId("crash-announcement").textContent).toMatch(
        /cash out confirmed\. the server paid 23\.50000000/i,
      ),
    );
  });

  it("announces a refusal as an error rather than a silent failed tap", async () => {
    api.placeBet.mockResolvedValue({
      ok: false,
      reason: "Not enough balance for that stake.",
      code: "INSUFFICIENT_FUNDS",
    } as BetResult);
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));

    await waitFor(() =>
      expect(screen.getByTestId("crash-announcement").textContent).toMatch(
        /bet error: not enough balance/i,
      ),
    );
  });

  it("opens the published rules disclosure from the crash screen", async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId("rules-button"));
    expect(await screen.findByRole("dialog", { name: /crash rules & rtp/i })).toBeTruthy();
  });
});