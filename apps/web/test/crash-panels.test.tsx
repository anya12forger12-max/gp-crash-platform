// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";

import { CrashScreen } from "../src/features/crash/crash-screen.js";
import { RealtimeContext, type RealtimeApi } from "../src/realtime/RealtimeProvider.js";
import { sessionReducer, roundSnapshot } from "../src/app/store.js";
import { feedReducer } from "../src/realtime/feed-slice.js";
import { chatReducer } from "../src/realtime/chat-slice.js";
import type { BetResult } from "../src/realtime/RealtimeProvider.js";
import type { PanelId } from "../src/features/crash/stake.js";

/**
 * Focused tests for the two Aviator bet panels.
 *
 * The canonical single-panel flow stays covered in `crash-betting.test.tsx`; this
 * file is about isolation: a pending, failing or auto-betting panel must not touch
 * the other panel's stake, error, open bet or controls. Money values stay strings
 * end to end, and no payout is computed in the browser.
 */

const AUTO_PATH = "/v1/games/crash/auto-sessions";

const api = vi.hoisted(() => ({
  connected: true,
  protocolSupported: false,
  useSocket: false,
  dropProtocolBet: false,
  emitted: [] as Array<{ event: string; payload: Record<string, unknown> }>,
  handlers: new Map<string, Array<(payload: unknown) => void>>(),
  placeBet: vi.fn(),
  cashout: vi.fn(),
  cancel: vi.fn(),
  apiCall: vi.fn(),
}));

vi.mock("../src/features/crash/canvas.js", () => {
  class StubRenderer {
    mount = async () => {};
    destroy = () => {};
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
    realtimeSocket: () =>
      api.useSocket
        ? ({
            on: (event: string, handler: (payload: unknown) => void) => {
              const handlers = api.handlers.get(event) ?? [];
              handlers.push(handler);
              api.handlers.set(event, handlers);
            },
            off: (event: string, handler: (payload: unknown) => void) => {
              api.handlers.set(
                event,
                (api.handlers.get(event) ?? []).filter((existing) => existing !== handler),
              );
            },
            emit: (
              event: string,
              payload: Record<string, unknown>,
              ack: (reply: unknown) => void,
            ) => {
              api.emitted.push({ event, payload });
              if (event !== "protocol" || !api.protocolSupported) return;
              const t = payload.t;
              if (t === "snapshot") {
                ack({ t: "snapshot", reqId: payload.reqId, ok: true, data: {} });
              } else if (t === "bet") {
                if (api.dropProtocolBet) return;
                ack({
                  t: "bet_ok",
                  reqId: payload.reqId,
                  data: { betId: payload.panel === "s" ? "bet-s" : "bet-f" },
                });
              } else if (t === "auto_start") {
                ack({
                  t: "auto_start",
                  reqId: payload.reqId,
                  ok: true,
                  data: { session: { id: "protocol-session", panel: payload.panel ?? "f", status: "active" } },
                });
              } else if (t === "auto_stop") {
                ack({ t: "auto_stop", reqId: payload.reqId, ok: true, data: {} });
              }
            },
          } as never)
        : null,
    newIdempotencyKey: () => "11111111-1111-4111-8111-111111111111",
  };
});

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>("../src/api/client.js");
  return {
    ...actual,
    api: (path: string, opts?: unknown) => api.apiCall(path, opts),
    endpoints: {
      ...actual.endpoints,
      gameRules: vi.fn(async () => ({
        limits: { minBet: "1", maxBet: "100000", autoCashoutMax: "1000" },
      })),
      balance: vi.fn(async () => ({ balance: "1000" })),
      // The round is already seeded in the test store; do not let the poll overwrite it.
      crashCurrent: vi.fn(async () => {
        throw new Error("offline");
      }),
    },
  };
});

function renderPanels() {
  const store = configureStore({ reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer } });
  store.dispatch(roundSnapshot({ roundId: "round-1", status: "waiting", serverSeedHash: "a".repeat(64) }));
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

const panel = (id: PanelId) => screen.getByTestId(`panel-${id}`);
const stake = (id: PanelId) =>
  within(screen.getByTestId(`stake-${id}`)).getByRole("textbox", { name: /bet amount/i });
const placeButton = (id: PanelId) =>
  within(panel(id)).getByTestId(id === "f" ? "place-bet" : "place-bet-s");
const control = (id: PanelId, name: RegExp) => within(panel(id)).getByRole("switch", { name });

function autoResponse(path: string, opts: unknown): unknown {
  const body = (opts as { body?: { panel?: string; amount?: string; rounds?: number } } | undefined)?.body;
  if (path === AUTO_PATH && body?.panel) {
    return {
      session: {
        id: `session-${body.panel}`,
        panel: body.panel,
        status: "active",
        amount: body.amount ?? "10",
        roundsLeft: body.rounds ?? 5,
      },
    };
  }
  return { ok: true };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.connected = true;
  api.protocolSupported = false;
  api.useSocket = false;
  api.dropProtocolBet = false;
  api.emitted.length = 0;
  api.handlers.clear();
  api.placeBet.mockResolvedValue({ ok: true, betId: "bet-1" } as BetResult);
  api.cashout.mockResolvedValue({ ok: true });
  api.cancel.mockResolvedValue({ ok: true });
  api.apiCall.mockImplementation(async (path: string, opts?: unknown) => autoResponse(path, opts));
});

afterEach(() => cleanup());

describe("two independent bet panels", () => {
  it("renders both panels with separately editable stakes and controls", () => {
    renderPanels();
    expect(panel("f")).toBeTruthy();
    expect(panel("s")).toBeTruthy();

    fireEvent.change(stake("f"), { target: { value: "12.5" } });
    fireEvent.change(stake("s"), { target: { value: "30" } });
    expect((stake("f") as HTMLInputElement).value).toBe("12.5");
    expect((stake("s") as HTMLInputElement).value).toBe("30");

    fireEvent.click(control("f", /panel 1 \(f\) auto cash-out/i));
    expect(within(panel("f")).getByRole("textbox", { name: /panel 1 \(f\) auto cash-out multiplier/i })).toBeTruthy();
    expect(within(panel("s")).queryByRole("textbox", { name: /auto cash-out multiplier/i })).toBeNull();

    fireEvent.click(control("s", /panel 2 \(s\) auto bet/i));
    expect(within(panel("s")).getByTestId("auto-settings-s")).toBeTruthy();
    expect(within(panel("f")).queryByTestId("auto-settings-f")).toBeNull();
  });

  it("offers the PDF quick amounts and writes them to the panel stake", () => {
    renderPanels();

    fireEvent.click(screen.getByTestId("quick-stake-f-10"));
    expect((stake("f") as HTMLInputElement).value).toBe("10");

    fireEvent.click(screen.getByTestId("quick-stake-s-500"));
    expect((stake("s") as HTMLInputElement).value).toBe("500");
  });

  it("applies Aviator quick amounts as fixed stakes without leaking across panels", () => {
    renderPanels();
    const quick = (id: PanelId, amount: string) => within(panel(id)).getByTestId(`quick-stake-${id}-${amount}`);

    // Give the second panel a value that differs from every quick amount so a
    // cross-panel leak is observable (the default stake is "10").
    fireEvent.change(stake("s"), { target: { value: "30" } });

    fireEvent.change(stake("f"), { target: { value: "25" } });
    fireEvent.click(quick("f", "50"));
    expect((stake("f") as HTMLInputElement).value).toBe("50");

    fireEvent.click(quick("f", "10"));
    expect((stake("f") as HTMLInputElement).value).toBe("10");

    // Quick amounts must not leak across panels.
    expect((stake("s") as HTMLInputElement).value).toBe("30");
  });

  it("keeps the manual multiplier chips working alongside quick amounts", () => {
    renderPanels();
    fireEvent.change(stake("f"), { target: { value: "10" } });
    fireEvent.click(within(panel("f")).getByRole("button", { name: "2×" }));

    expect((stake("f") as HTMLInputElement).value).toBe("20");
  });

  it("uses the PDF desktop breakpoint for the two-panel layout", () => {
    renderPanels();
    const layout = screen.getByTestId("panel-f").parentElement;
    expect(layout?.classList.contains("lg:grid-cols-2")).toBe(true);
  });

  it("lets one panel place a bet while the other is still pending", async () => {
    let releaseFirst: (result: BetResult) => void = () => {};
    api.placeBet
      .mockImplementationOnce(
        () =>
          new Promise<BetResult>((resolve) => {
            releaseFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ ok: true, betId: "bet-s" } as BetResult);
    renderPanels();

    fireEvent.click(placeButton("f"));
    fireEvent.click(placeButton("s"));

    expect(await within(panel("s")).findByTestId("cancel-bet-s")).toBeTruthy();
    expect(placeButton("f").textContent).toMatch(/placing/i);
    expect(api.placeBet).toHaveBeenCalledTimes(2);

    releaseFirst({ ok: true, betId: "bet-f" });
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();
    expect(within(panel("f")).queryByTestId("bet-error")).toBeNull();
  });

  it("keeps a placed bet when the other panel is refused", async () => {
    api.placeBet
      .mockResolvedValueOnce({ ok: true, betId: "bet-f" } as BetResult)
      .mockResolvedValueOnce({ ok: false, reason: "Not enough balance", code: "INSUFFICIENT_FUNDS" } as BetResult);
    renderPanels();

    fireEvent.click(placeButton("f"));
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();

    fireEvent.click(placeButton("s"));
    expect(await within(panel("s")).findByTestId("bet-error-s")).toBeTruthy();
    expect(within(panel("f")).getByTestId("cancel-bet")).toBeTruthy();
    expect(within(panel("f")).queryByTestId("bet-error")).toBeNull();
  });

  it("rejects malformed decimal stakes without touching the other panel", async () => {
    renderPanels();
    fireEvent.change(stake("f"), { target: { value: "1.123456789" } });
    fireEvent.click(placeButton("f"));

    const error = await within(panel("f")).findByTestId("bet-error");
    expect(error.textContent).toMatch(/at most 8 decimal places/i);
    expect(api.placeBet).not.toHaveBeenCalled();

    fireEvent.click(placeButton("s"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1));
    expect(api.placeBet.mock.calls[0]![0].amount).toBe("10");
    expect(within(panel("s")).queryByTestId("bet-error-s")).toBeNull();
  });

  it("shows the combined active stake and refuses to exceed the per-player cap", async () => {
    renderPanels();
    fireEvent.change(stake("f"), { target: { value: "60000" } });
    fireEvent.click(placeButton("f"));
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();
    expect(screen.getByTestId("combined-stake").textContent).toMatch(/60000/);

    fireEvent.change(stake("s"), { target: { value: "60000" } });
    fireEvent.click(placeButton("s"));
    const error = await within(panel("s")).findByTestId("bet-error-s");
    expect(error.textContent).toMatch(/combined active stake would be 120000, above the per-player cap 100000/i);
    expect(error.textContent).toMatch(/server is the authority/i);
    expect(api.placeBet).toHaveBeenCalledTimes(1);
  });

  it("keeps auto-cashout and auto-bet settings inside their own panel", async () => {
    renderPanels();
    fireEvent.click(control("f", /panel 1 \(f\) auto cash-out/i));
    fireEvent.change(
      within(panel("f")).getByRole("textbox", { name: /panel 1 \(f\) auto cash-out multiplier/i }),
      { target: { value: "3.5" } },
    );
    fireEvent.click(control("f", /panel 1 \(f\) auto bet/i));
    fireEvent.change(within(panel("f")).getByRole("textbox", { name: /panel 1 \(f\) auto rounds/i }), {
      target: { value: "7" },
    });

    expect(control("s", /panel 2 \(s\) auto bet/i).getAttribute("aria-checked")).toBe("false");
    expect(within(panel("s")).queryByTestId("auto-settings-s")).toBeNull();
    expect(within(panel("s")).queryByRole("textbox", { name: /auto cash-out multiplier/i })).toBeNull();

    fireEvent.click(placeButton("s"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1));
    expect(api.placeBet.mock.calls[0]![0].autoCashout).toBeUndefined();

    fireEvent.click(placeButton("f"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(2));
    expect(api.placeBet.mock.calls[1]![0].autoCashout).toBe("3.5");
  });

  it("starts and stops auto sessions through the REST client without cross-panel state", async () => {
    renderPanels();
    fireEvent.click(control("f", /panel 1 \(f\) auto bet/i));
    fireEvent.change(within(panel("f")).getByRole("textbox", { name: /panel 1 \(f\) auto target win/i }), {
      target: { value: "50" },
    });
    fireEvent.click(within(panel("f")).getByTestId("start-auto"));

    await waitFor(() =>
      expect(api.apiCall).toHaveBeenCalledWith(AUTO_PATH, {
        method: "POST",
        body: expect.objectContaining({
          panel: "f",
          amount: "10",
          rounds: 5,
          stopRules: { singleWinAbove: "50" },
        }),
      }),
    );
    expect(within(panel("f")).getByText("Auto active")).toBeTruthy();
    expect(within(panel("s")).queryByText("Auto active")).toBeNull();

    fireEvent.click(within(panel("f")).getByTestId("stop-auto"));
    await waitFor(() =>
      expect(api.apiCall).toHaveBeenCalledWith(`${AUTO_PATH}/session-f/stop`, { method: "POST", body: {} }),
    );
    expect(within(panel("f")).queryByText("Auto active")).toBeNull();
    expect(within(panel("s")).queryByText("Auto active")).toBeNull();
  });

  it("stops a live auto session when its own switch is turned off", async () => {
    renderPanels();
    fireEvent.click(control("f", /panel 1 \(f\) auto bet/i));
    fireEvent.click(within(panel("f")).getByTestId("start-auto"));
    await waitFor(() => expect(within(panel("f")).getByText("Auto active")).toBeTruthy());

    fireEvent.click(control("f", /panel 1 \(f\) auto bet/i));
    await waitFor(() =>
      expect(api.apiCall).toHaveBeenCalledWith(`${AUTO_PATH}/session-f/stop`, { method: "POST", body: {} }),
    );
    expect(within(panel("f")).queryByText("Auto active")).toBeNull();
    expect(control("s", /panel 2 \(s\) auto bet/i).getAttribute("aria-checked")).toBe("false");
  });

  it("lists both panels in My Bets and routes a cash-out to its owning panel", async () => {
    api.protocolSupported = true;
    api.useSocket = true;
    renderPanels();

    fireEvent.click(placeButton("f"));
    fireEvent.click(placeButton("s"));
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();
    expect(await within(panel("s")).findByTestId("cancel-bet-s")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /mine/i }));
    expect(screen.getByTestId("my-bet-f").textContent).toMatch(/10/);
    expect(screen.getByTestId("my-bet-s").textContent).toMatch(/10/);

    const handlers = api.handlers.get("bet:cashed_out") ?? [];
    expect(handlers.length).toBe(1);
    act(() => {
      handlers[0]!({ betId: "bet-s", payout: "23.50000000", balance: "123.00000000" });
    });

    expect((await within(panel("s")).findByTestId("settled-s")).textContent).toMatch(/23\.50000000/);
    expect(within(panel("f")).queryByTestId("settled")).toBeNull();
    expect(within(panel("f")).getByTestId("cancel-bet")).toBeTruthy();
    expect(screen.getByTestId("crash-announcement").textContent).toMatch(/server paid 23\.50000000/);
  });

  it("prefers the optional protocol envelope when the gateway answers it", async () => {
    api.protocolSupported = true;
    api.useSocket = true;
    renderPanels();

    await waitFor(() => expect(api.emitted.some((row) => row.payload.t === "snapshot")).toBe(true));
    fireEvent.click(placeButton("f"));

    await waitFor(() =>
      expect(api.emitted.some((row) => row.payload.t === "bet" && row.payload.panel === "f")).toBe(true),
    );
    expect(api.placeBet).not.toHaveBeenCalled();
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();
    expect(within(panel("s")).queryByTestId("cancel-bet-s")).toBeNull();
  });

  it("replays the same UUID key through REST when a protocol reply is lost", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    api.protocolSupported = true;
    api.useSocket = true;
    api.dropProtocolBet = true;
    renderPanels();

    fireEvent.click(placeButton("f"));
    await waitFor(() => expect(api.placeBet).toHaveBeenCalledTimes(1), { timeout: 3000 });

    const envelope = api.emitted.find((row) => row.payload.t === "bet")!.payload;
    expect(envelope.reqId).toBe(key);
    expect(envelope.idempotencyKey).toBe(key);
    expect(api.placeBet.mock.calls[0]![0]).toMatchObject({ idempotencyKey: key });
    expect(await within(panel("f")).findByTestId("cancel-bet")).toBeTruthy();
  });
});
