// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { CrashScreen } from "../src/features/crash/crash-screen.js";
import { RealtimeContext, type RealtimeApi } from "../src/realtime/RealtimeProvider.js";
import { sessionReducer, roundSnapshot, roundCrashed, type CrashRound } from "../src/app/store.js";
import { feedReducer } from "../src/realtime/feed-slice.js";
import { chatReducer } from "../src/realtime/chat-slice.js";
import type { BetResult } from "../src/realtime/RealtimeProvider.js";
import { endpoints } from "../src/api/client.js";
import { soundEnabled } from "../src/features/crash/sound.js";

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
}));

/** The user-room socket is per-tab; capture handlers so settlement frames can be replayed. */
const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Array<(payload: never) => void>>();
  return {
    on: (event: string, fn: (payload: never) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    off: (event: string, fn: (payload: never) => void) => {
      handlers.set(event, (handlers.get(event) ?? []).filter((h) => h !== fn));
    },
    emit: (event: string, payload: never) => {
      for (const fn of handlers.get(event) ?? []) fn(payload);
    },
  };
});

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
  // Two panels must never share a key: the first call still returns the value
  // the older single-bet tests assert, later calls are distinct.
  let testKeyCounter = 1;
  return {
    ...actual,
    realtimeSocket: () => socketMock,
    newIdempotencyKey: () => `bet-test-key-${String(testKeyCounter++).padStart(4, "0")}`,
  };
});

function renderScreen(snapshot: Partial<CrashRound> = {}) {
  const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
  store.dispatch(roundSnapshot({
    roundId: "round-1",
    status: "waiting",
    serverSeedHash: "a".repeat(64),
    ...snapshot,
  }));
  expect(store.getState().session.crash.status).toBe(snapshot.status ?? "waiting");
  const value: RealtimeApi = {
    connected: api.connected,
    placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
    cashout: api.cashout as unknown as RealtimeApi["cashout"],
    cancel: api.cancel as unknown as RealtimeApi["cancel"],
  };
  return {
    ...render(
      <Provider store={store}>
        <RealtimeContext.Provider value={value}>
          <MemoryRouter>
            <CrashScreen />
          </MemoryRouter>
        </RealtimeContext.Provider>
      </Provider>,
    ),
    store,
  };
}

/** Restore jsdom's own clipboard property after the seed-copy test. */
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.removeItem("gp.sound");
  api.connected = true;
  api.placeBet.mockResolvedValue({ ok: true, betId: "bet-1" } as BetResult);
  api.cashout.mockResolvedValue({ ok: true });
  // Keep the REST snapshot from racing a test's explicit round state. The
  // countdown and cash-out tests must see only the state they dispatched.
  vi.spyOn(endpoints, "crashCurrent").mockReturnValue(new Promise(() => {}) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

describe("placing a real bet", () => {
  it("sends the stake to the server as the exact string typed", async () => {
    renderScreen();
    const input = screen.getByLabelText(/stake|amount/i, { selector: "input" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "25.50000000" } });
    fireEvent.click(screen.getByTestId("place-bet"));

    await waitFor(() => expect(api.placeBet).toHaveBeenCalled());
    const sent = api.placeBet.mock.calls[0]![0];
    // never through Number(): the project's rule is decimal strings, never floats
    expect(sent.amount).toBe("25.50000000");
    expect(sent.roundId).toBe("round-1");
    expect(sent.panel).toBe("f");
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

  it("uses the single prompt-4 sound preference on the game surface", () => {
    renderScreen();
    const toggle = screen.getByTestId("sound-toggle");
    const control = toggle.querySelector("button")!;
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(soundEnabled()).toBe(false);
    fireEvent.click(control);
    expect(soundEnabled()).toBe(true);
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  it("supports a guarded C shortcut that only invokes the existing cash-out action", async () => {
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
    await screen.findByTestId("cash-out");

    // typing in an input, held keys and repeats must never cash out
    fireEvent.keyDown(screen.getByLabelText("Bet amount"), { key: "c" });
    fireEvent.keyDown(window, { key: "c", repeat: true });
    expect(api.cashout).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(api.cashout).toHaveBeenCalledTimes(1));
    expect(api.cashout).toHaveBeenCalledWith("bet-1");
    fireEvent.keyDown(window, { key: "c" });
    expect(api.cashout).toHaveBeenCalledTimes(1);
  });

  it("re-arms the C shortcut after a refused cash-out but not after a confirmed one", async () => {
    api.cashout
      .mockResolvedValueOnce({ ok: false, reason: "Connection lost" })
      .mockResolvedValueOnce({ ok: true, payout: "18.50" });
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
    await screen.findByTestId("cash-out");

    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(api.cashout).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Connection lost/)).toBeTruthy();

    // A refusal must not consume the one-shot guard: the same bet can be retried.
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(api.cashout).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.cashout).toHaveBeenCalledWith("bet-1"));

    // A successful acknowledgement stays single-shot.
    fireEvent.keyDown(window, { key: "c" });
    expect(api.cashout).toHaveBeenCalledTimes(2);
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

  it("opens the in-game rules without leaving the table", async () => {
    renderScreen();
    fireEvent.click(screen.getByTestId("game-guide-open"));
    expect(await screen.findByRole("dialog", { name: /how to play crash/i })).toBeTruthy();
    fireEvent.click(screen.getByTestId("guide-close-action"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /how to play crash/i })).toBeNull());
  });

  it("runs two independent stakes with distinct keys and cash-outs", async () => {
    api.placeBet
      .mockResolvedValueOnce({ ok: true, betId: "bet-1" } as BetResult)
      .mockResolvedValueOnce({ ok: true, betId: "bet-2" } as BetResult);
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
    expect(await screen.findByText(/Stake placed: 10/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: /add second stake/i }));
    fireEvent.click(await screen.findByTestId("place-second-bet"));
    expect(await screen.findByText(/Second stake: 10/i)).toBeTruthy();

    expect(api.placeBet).toHaveBeenCalledTimes(2);
    const keys = api.placeBet.mock.calls.map((call) => call[0].idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect(api.placeBet.mock.calls.map((call) => call[0].panel)).toEqual(["f", "s"]);

    act(() => {
      store.dispatch(roundSnapshot({ roundId: "round-1", status: "running", startedAt: Date.now() }));
    });
    fireEvent.click(await screen.findByTestId("cash-out-second"));
    await waitFor(() => expect(api.cashout).toHaveBeenCalledWith("bet-2"));
    fireEvent.click(await screen.findByTestId("cash-out"));
    await waitFor(() => expect(api.cashout).toHaveBeenCalledWith("bet-1"));
  });

  it("runs Auto Play on waiting rounds and stops on a cash-decrease condition", async () => {
    vi.spyOn(endpoints, "balance")
      // mount, start, then the first settled round
      .mockResolvedValueOnce({ balance: "100", currency: "INR" } as never)
      .mockResolvedValueOnce({ balance: "100", currency: "INR" } as never)
      .mockResolvedValueOnce({ balance: "94", currency: "INR" } as never);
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

    fireEvent.click(screen.getByRole("switch", { name: /cash decreases/i }));
    fireEvent.change(screen.getByTestId("autoplay-stop-loss-input"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("autoplay-start"));
    await waitFor(() => expect(screen.getByTestId("autoplay-remaining").textContent).toMatch(/10 left/));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1));

    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-1", crashPoint: 1.5 }));
    });
    act(() => {
      store.dispatch(roundSnapshot({ roundId: "round-2", status: "waiting", serverSeedHash: "b".repeat(64) }));
    });
    expect(await screen.findByTestId("autoplay-notice").catch(() => null)).toBeTruthy();
    expect(screen.getByTestId("autoplay-notice").textContent).toMatch(/cash decreased/i);
    expect(screen.queryByTestId("autoplay-remaining")).toBeNull();
    expect(api.placeBet).toHaveBeenCalledTimes(1);
  });

  it("routes a cash-out frame by bet id so a second stake cannot clear the primary", async () => {
    api.placeBet
      .mockResolvedValueOnce({ ok: true, betId: "bet-1" } as BetResult)
      .mockResolvedValueOnce({ ok: true, betId: "bet-2" } as BetResult);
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
    await screen.findByText(/Stake placed: 10/i);
    fireEvent.click(screen.getByRole("switch", { name: /add second stake/i }));
    fireEvent.click(await screen.findByTestId("place-second-bet"));
    await screen.findByText(/Second stake: 10/i);
    act(() => {
      store.dispatch(roundSnapshot({ roundId: "round-1", status: "running", startedAt: Date.now() }));
    });

    act(() => {
      socketMock.emit("bet:cashed_out", { betId: "bet-2", payout: "20", balance: "120" } as never);
    });
    expect((await screen.findByTestId("settled-second")).textContent).toMatch(/20/);
    // The frame carries a bet id, not a slot: an unrelated payout must not
    // discard the still-live primary stake or its cash-out button.
    expect(screen.getByText(/Stake placed: 10/i)).toBeTruthy();
    expect(screen.getByTestId("cash-out")).toBeTruthy();

    act(() => {
      socketMock.emit("bet:rejected", { reason: "second stake refused", code: "VALIDATION_ERROR" } as never);
    });
    expect(screen.getByText(/Stake placed: 10/i)).toBeTruthy();
  });

  it("keeps the Auto Play stake visible and refuses to restart after an explicit stop", async () => {
    let finishBalance: ((value: unknown) => void) | undefined;
    const pendingBalance = new Promise((resolve) => {
      finishBalance = resolve;
    });
    vi.spyOn(endpoints, "balance")
      .mockResolvedValueOnce({ balance: "100", currency: "INR" } as never)
      .mockResolvedValueOnce({ balance: "100", currency: "INR" } as never)
      .mockReturnValueOnce(pendingBalance as never);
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

    fireEvent.click(screen.getByRole("switch", { name: /cash decreases/i }));
    fireEvent.change(screen.getByTestId("autoplay-stop-loss-input"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("autoplay-start"));
    await waitFor(() => expect(screen.getByTestId("autoplay-remaining").textContent).toMatch(/10 left/));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1));
    // Auto Play uses the same primary panel; the bet is visible and cashable.
    expect(await screen.findByText(/Stake placed: 10/i)).toBeTruthy();

    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-1", crashPoint: 1.5 }));
    });
    fireEvent.click(screen.getByTestId("autoplay-stop"));
    await act(async () => {
      finishBalance?.({ balance: "94", currency: "INR" });
      await pendingBalance;
    });
    expect(screen.queryByTestId("autoplay-remaining")).toBeNull();
    expect(api.placeBet).toHaveBeenCalledTimes(1);
  });

  it("reuses the idempotency key after an ambiguous timeout", async () => {
    api.placeBet
      .mockResolvedValueOnce({ ok: false, reason: "the server did not answer in time; nothing was confirmed" } as BetResult)
      .mockResolvedValueOnce({ ok: true, betId: "bet-1" } as BetResult);
    renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    expect((await screen.findByTestId("bet-error")).textContent).toMatch(/did not answer in time/i);

    fireEvent.click(screen.getByTestId("place-bet"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(2));
    const keys = api.placeBet.mock.calls.map((call) => call[0].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it("multiplies money with decimal.js and validates auto cash-out before placing", async () => {
    renderScreen();
    const amount = screen.getByLabelText(/stake|amount/i, { selector: "input" }) as HTMLInputElement;
    fireEvent.change(amount, { target: { value: "0.00000001" } });
    fireEvent.click(screen.getByText("2×"));
    expect(amount.value).toBe("0.00000002");

    fireEvent.change(amount, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("switch", { name: /auto cash-out/i }));
    const at = screen.getByLabelText(/auto cash-out multiplier/i) as HTMLInputElement;
    fireEvent.change(at, { target: { value: "1.2.3" } });
    fireEvent.click(screen.getByTestId("place-bet"));
    expect((await screen.findByTestId("bet-error")).textContent).toMatch(/valid auto cash-out/i);
    expect(api.placeBet).not.toHaveBeenCalled();

    fireEvent.change(at, { target: { value: "1.5" } });
    fireEvent.click(screen.getByTestId("place-bet"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1));
    expect(api.placeBet.mock.calls[0]![0].autoCashout).toBe("1.5");
  });
});

describe("Aviator crash UX", () => {
  it("loads Top through the server wins panel only while that tab is active", async () => {
    const topWins = vi.spyOn(endpoints, "topWins").mockResolvedValue({
      period: "day",
      from: "2026-11-26T00:00:00.000Z",
      to: "2026-11-27T00:00:00.000Z",
      entries: [{
        username: "a***e",
        amount: "10",
        multiplier: "9.90",
        win: "99",
        settledAt: new Date().toISOString(),
      }],
    });
    renderScreen();
    expect(topWins).not.toHaveBeenCalled();

    for (const name of [/🎰 All/, /✨ Wins/, /🎯 Mine/, /💬 Chat/]) {
      fireEvent.click(screen.getByRole("tab", { name }));
      expect(topWins).not.toHaveBeenCalled();
    }

    fireEvent.click(screen.getByRole("tab", { name: /🏆 Top/ }));
    expect(await screen.findByTestId("top-wins-panel")).toBeTruthy();
    expect(await screen.findByText("a***e")).toBeTruthy();
    expect(topWins).toHaveBeenCalledWith("day");
  });

  it("uses tablist semantics and arrow/Home/End keyboard navigation", () => {
    renderScreen();
    expect(screen.getByRole("tablist", { name: "Crash feed" })).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(5);

    const all = screen.getByRole("tab", { name: /🎰 All/ });
    const wins = screen.getByRole("tab", { name: /✨ Wins/ });
    const top = screen.getByRole("tab", { name: /🏆 Top/ });
    expect(all.getAttribute("aria-selected")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBeNull();
    expect(all.getAttribute("aria-controls")).toBe("crash-feed-panel");
    expect(all.tabIndex).toBe(0);
    expect(wins.tabIndex).toBe(-1);
    expect(screen.getByRole("tabpanel", { name: /🎰 All/ }).getAttribute("id")).toBe("crash-feed-panel");

    fireEvent.keyDown(all, { key: "ArrowRight" });
    expect(wins.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(wins);

    fireEvent.keyDown(wins, { key: "End" });
    expect(top.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(top);

    fireEvent.keyDown(top, { key: "Home" });
    expect(all.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(all);

    // ArrowLeft wraps from the first tab to the last one.
    fireEvent.keyDown(all, { key: "ArrowLeft" });
    expect(top.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(top);
  });

  it("shows only the server countdown and announces server crash facts politely", async () => {
    const { store } = renderScreen({ status: "waiting", nextRoundIn: 5 });
    expect(screen.getByText(/Next round in 5s/i)).toBeTruthy();
    const live = screen.getByTestId("crash-live-region");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toContain("5");
    expect(live.textContent).not.toMatch(/%/);

    act(() => {
      store.dispatch(roundCrashed({ roundId: "round-1", crashPoint: 2.34 }));
    });
    await waitFor(() => expect(live.textContent).toContain("2.34"));
    expect(live.textContent).not.toMatch(/%/);
  });

  it("shows and copies the committed server seed hash and keeps Fairness reachable", async () => {
    const seed = "b".repeat(64);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderScreen({ serverSeedHash: seed });
    expect(screen.getByTestId("server-seed-hash").textContent).toContain(seed);
    fireEvent.click(screen.getByTestId("copy-seed-hash"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(seed));
    expect(screen.getByTestId("fairness-link").getAttribute("aria-label")).toBe("Verify fairness");
  });

  it("labels cash out with the server-confirmed multiplier, not a computed payout", async () => {
    const { store } = renderScreen();
    fireEvent.click(screen.getByTestId("place-bet"));
    expect(await screen.findByTestId("cancel-bet")).toBeTruthy();

    act(() => {
      store.dispatch(roundSnapshot({ roundId: "round-1", status: "running", multiplier: 3.75 }));
    });
    const cashout = await screen.findByTestId("cash-out");
    expect(cashout.textContent).toContain("3.75×");
    expect(cashout.textContent).not.toMatch(/₹/);
    fireEvent.click(cashout);
    await waitFor(() => expect(api.cashout).toHaveBeenCalledWith("bet-1"));
  });
});
describe("history round fairness", () => {
  it("keeps each revealed round's own seed hash and revealed seed in history", async () => {
    renderScreen();
    act(() => {
      socketMock.emit("protocol", {
        t: "crash",
        data: {
          roundId: "round-revealed",
          crashPoint: "3.12",
          serverSeedHash: "c".repeat(64),
          serverSeed: "server-seed-revealed",
          clientSeed: "client-seed",
          nonce: 7,
        },
      });
    });

    const chip = screen.getByText(/3.12/, { selector: "*" }).closest("button");
    expect(chip).toBeTruthy();
    fireEvent.click(chip!);

    expect((await screen.findByTestId("history-seed-hash")).textContent).toBe("c".repeat(64));
    expect(screen.getByTestId("history-revealed-seed").textContent).toBe("server-seed-revealed");
    expect(screen.getByText("Nonce 7")).toBeTruthy();
  });
});
