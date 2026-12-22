// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import {
  clearReducedMotionCache,
  cssColorVar,
  isCashoutShortcut,
  multiplierBand,
  uiPhase,
} from "../src/features/crash/prompt4.js";
import { setSoundEnabled, soundEnabled } from "../src/features/crash/sound.js";
import { computeCrashPointBrowser } from "../src/features/fairness/verify.js";
import { computeCrashPoint } from "@gp/shared-types";
import {
  FairnessDialog,
  HistoryStrip,
  RoundStatus,
  RulesDialog,
  SoundToggle,
  TopWins,
} from "../src/features/crash/components/index.js";
import { CrashScreen } from "../src/features/crash/crash-screen.js";
import { RealtimeContext, type RealtimeApi } from "../src/realtime/RealtimeProvider.js";
import { feedReducer, win } from "../src/realtime/feed-slice.js";
import { chatReducer } from "../src/realtime/chat-slice.js";
import { sessionReducer, roundSnapshot } from "../src/app/store.js";

const api = vi.hoisted(() => ({
  connected: true,
  placeBet: vi.fn(),
  cashout: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("../src/features/crash/canvas.js", () => {
  class StubRenderer {
    mount = async () => {};
    destroy = () => {};
    onFrame = () => () => {};
    draw = () => {};
    tickEffects = () => {};
    cashout = () => {};
  }
  return { CrashRenderer: StubRenderer };
});

vi.mock("../src/realtime/socket.js", async () => {
  const actual = await vi.importActual<typeof import("../src/realtime/socket.js")>(
    "../src/realtime/socket.js",
  );
  return { ...actual, realtimeSocket: () => null, newIdempotencyKey: () => "p4-key" };
});

beforeEach(() => {
  vi.clearAllMocks();
  setSoundEnabled(false);
  clearReducedMotionCache();
  api.connected = true;
  api.cashout.mockResolvedValue({ ok: true });
  api.placeBet.mockResolvedValue({ ok: true, betId: "bet-1" });
});

afterEach(() => cleanup());

describe("prompt 4 presentation rules", () => {
  it("maps canonical status onto the reference phases", () => {
    expect(uiPhase({})).toBe("WAITING");
    expect(uiPhase({ status: "waiting", roundId: "r1" })).toBe("BETTING");
    expect(uiPhase({ status: "running" })).toBe("FLYING");
    expect(uiPhase({ status: "crashed" })).toBe("CRASHED");
    expect(uiPhase({ status: "running", connected: false })).toBe("RECONNECTING");
  });

  it("uses the same multiplier bands as the shared component", () => {
    expect(multiplierBand(1.99)).toBe("low");
    expect(multiplierBand(2)).toBe("mid");
    expect(multiplierBand(9.99)).toBe("mid");
    expect(multiplierBand(10)).toBe("high");
  });

  it("does not steal keystrokes from text fields", () => {
    expect(isCashoutShortcut({ key: "c" })).toBe(true);
    expect(isCashoutShortcut({ key: "C", target: document.createElement("input") })).toBe(false);
    expect(isCashoutShortcut({ key: "Enter" })).toBe(false);
  });

  it("falls back to a numeric colour when a CSS token is not a hex value", () => {
    expect(cssColorVar("--definitely-not-a-token", 0x123456)).toBe(0x123456);
  });

  it("recomputes the server's crash point in the browser", async () => {
    const cases: Array<[string, string, number]> = [
      ["server-seed-0001", "changeme", 1],
      ["a81b32", "client-seed-7", 42],
      ["x".repeat(64), "", 999],
    ];
    for (const [serverSeed, clientSeed, nonce] of cases) {
      const browser = await computeCrashPointBrowser(serverSeed, clientSeed, nonce);
      const server = computeCrashPoint(serverSeed, clientSeed, nonce).toString();
      expect(Number(browser)).toBe(Number(server));
      expect(browser).toMatch(/^\d+\.\d{2}$/);
    }
  });
});

describe("sound stays opt-in", () => {
  it("is off by default and persists an explicit choice", () => {
    localStorage.removeItem("gp.sound");
    expect(soundEnabled()).toBe(false);
    render(<SoundToggle />);
    fireEvent.click(screen.getByRole("switch", { name: /sound/i }));
    expect(soundEnabled()).toBe(true);
    cleanup();
    render(<SoundToggle />);
    expect(screen.getByRole("switch", { name: /sound/i }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("prompt 4 components", () => {
  it("renders an accessible phase label without announcing every tick", () => {
    render(<RoundStatus phase="FLYING" roundId="round-12345" />);
    expect(screen.getByTestId("round-status")).toBeTruthy();
    expect(screen.getByText(/round round-12/i)).toBeTruthy();
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  });

  it("opens per-round revealed-seed detail from a history chip", async () => {
    render(
      <HistoryStrip
        values={[{
          value: 12.25,
          roundId: "round-12",
          seedHash: "b".repeat(64),
          revealedSeed: "revealed-server-seed",
          clientSeed: "client-seed",
          nonce: 42,
        }]}
        onVerify={() => undefined}
      />,
    );
    fireEvent.click(screen.getAllByRole("button")[0]!);
    expect((await screen.findByTestId("history-seed-hash")).textContent).toBe("b".repeat(64));
    expect(screen.getByTestId("history-revealed-seed").textContent).toBe("revealed-server-seed");
    expect(screen.getByText("client-seed")).toBeTruthy();
    expect(screen.getByText("Nonce 42")).toBeTruthy();
    expect(screen.getByText("round-12")).toBeTruthy();
  });

  it("opens round detail from a history chip", async () => {
    render(
      <HistoryStrip
        values={[1.5, 12.25]}
        seedHash={"a".repeat(64)}
        onVerify={() => undefined}
      />,
    );
    const chips = screen.getAllByRole("button");
    fireEvent.click(chips[1]!);
    expect(await screen.findByText(/crashed at/i)).toBeTruthy();
    expect(screen.getByText("a".repeat(64))).toBeTruthy();
  });

  it("sorts top wins by paid amount and switches period", () => {
    const now = Date.now();
    render(
      <TopWins
        wins={[
          { username: "a***z", payout: "10", multiplier: "2.00", at: now - 1000 },
          { username: "b***y", payout: "500", multiplier: "25.00", at: now - 2000 },
        ]}
      />,
    );
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]!.textContent).toContain("b***y");
    fireEvent.click(screen.getByRole("button", { name: /year/i }));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("opens and closes the rules dialog with Escape", async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      return <RulesDialog open={open} onClose={() => setOpen(false)} />;
    }
    render(<Harness />);
    expect(screen.getByText(/how to play/i)).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/how to play/i)).toBeNull());
  });

  it("explains a missing fairness commitment instead of inventing a result", async () => {
    render(<FairnessDialog open onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/revealed server seed/i), { target: { value: "seed" } });
    fireEvent.click(screen.getByRole("button", { name: /verify seed/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no published commitment/i);
  });
});

describe("crash screen prompt 4 integration", () => {
  function renderScreen() {
    const store = configureStore({
      reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer },
    });
    store.dispatch(roundSnapshot({
      roundId: "round-1",
      status: "waiting",
      startedAt: null,
      serverSeedHash: "a".repeat(64),
    }));
    store.dispatch(win({
      username: "w***n", amount: "10", payout: "250", multiplier: "25.00", game: "crash", at: Date.now(),
    }));
    const value: RealtimeApi = {
      connected: api.connected,
      placeBet: api.placeBet as unknown as RealtimeApi["placeBet"],
      cashout: api.cashout as unknown as RealtimeApi["cashout"],
      cancel: api.cancel as unknown as RealtimeApi["cancel"],
    };
    return {
      store,
      ...render(
        <Provider store={store}>
          <RealtimeContext.Provider value={value}>
            <MemoryRouter>
              <CrashScreen />
            </MemoryRouter>
          </RealtimeContext.Provider>
        </Provider>,
      ),
    };
  }

  it("exposes rules and fairness from the game surface", async () => {
    renderScreen();
    // The surviving main-line crash surface opens the in-game guide from the
    // canvas and links fairness to the dedicated verification route; the
    // prompt-4 dialogs themselves are covered directly above.
    fireEvent.click(screen.getByTestId("game-guide-open"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByTestId("guide-close-action"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const fairness = screen.getByTestId("fairness-link");
    expect(fairness.getAttribute("aria-label")).toMatch(/verify fairness/i);
  });

  it("cash out works with the C shortcut", async () => {
    const { store } = renderScreen();
    // place during BETTING, then let the server start the flight
    fireEvent.click(screen.getByTestId("place-bet"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalled());
    store.dispatch(roundSnapshot({
      roundId: "round-1",
      status: "running",
      startedAt: Date.now(),
      serverSeedHash: "a".repeat(64),
    }));
    await waitFor(() => expect(screen.getByTestId("cash-out")).toBeTruthy());
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(api.cashout).toHaveBeenCalled());
  });

  it("renders the Top tab from confirmed wins", async () => {
    renderScreen();
    fireEvent.click(screen.getByRole("tab", { name: /top/i }));
    expect(await screen.findByTestId("top-wins-panel")).toBeTruthy();
  });

  it("supports the second panel as an independent server-acked stake", async () => {
    renderScreen();
    fireEvent.click(screen.getByRole("switch", { name: /add second stake/i }));
    fireEvent.change(screen.getByLabelText(/second wager/i), { target: { value: "50" } });
    fireEvent.click(screen.getByTestId("place-second-bet"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalled());
    expect(api.placeBet.mock.calls[0]![0].amount).toBe("50");
    expect(screen.getByTestId("cancel-second-bet")).toBeTruthy();
  });

  it("exposes server-owned Auto Play without paying a bet locally", async () => {
    renderScreen();
    expect(await screen.findByTestId("autoplay-panel")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /stop if cash decreases by/i })).toBeTruthy();
    expect(api.placeBet).not.toHaveBeenCalled();
  });
});
