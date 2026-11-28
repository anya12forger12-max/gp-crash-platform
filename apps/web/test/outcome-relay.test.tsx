// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor, cleanup } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { useEffect } from "react";

import { RealtimeProvider, useBetting } from "../src/realtime/RealtimeProvider.js";
import { sessionReducer, feedReducer, chatReducer, sessionEstablished } from "../src/app/store.js";

/**
 * The crash screen used to grab the singleton socket on mount. When the socket
 * was replaced (token refresh / reconnect / session switch) its cash-out and
 * rejection handlers stayed on the old connection, so a real payout from the
 * server never reached the screen that had placed the bet.
 */
const made = vi.hoisted(() => ({ sockets: [] as Array<Record<string, unknown>> }));

function fakeSocket() {
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  return {
    on: vi.fn((event: string, cb: (p: unknown) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(cb);
    }),
    off: vi.fn((event: string, cb: (p: unknown) => void) => {
      handlers.get(event)?.delete(cb);
    }),
    emit: vi.fn(),
    connected: () => true,
    fire: (event: string, payload: unknown) => handlers.get(event)?.forEach((cb) => cb(payload)),
  };
}

vi.mock("../src/realtime/socket.js", async () => {
  const actual = await vi.importActual<typeof import("../src/realtime/socket.js")>(
    "../src/realtime/socket.js",
  );
  return {
    ...actual,
    connectRealtime: vi.fn(() => {
      const socket = fakeSocket();
      made.sockets.push(socket);
      return { socket, close: vi.fn(), connected: () => true };
    }),
  };
});

const cashed = vi.hoisted(() => vi.fn());
const rejected = vi.hoisted(() => vi.fn());

function Probe() {
  const betting = useBetting();
  const subscribe = betting.subscribeOutcomes;
  useEffect(() => subscribe?.({
    onCashedOut: (p) => cashed(p),
    onRejected: (p) => rejected(p),
  }), [subscribe]);
  return <span data-testid="connection-id">{betting.connectionId}</span>;
}

beforeEach(() => {
  vi.clearAllMocks();
  made.sockets.length = 0;
});

afterEach(cleanup);

describe("bet outcome listeners", () => {
  it("move to the new socket when the connection is replaced", async () => {
    const store = configureStore({
      reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer },
    });
    const user = { id: "u1", username: "alice", role: "player" as const };
    act(() => store.dispatch(sessionEstablished({ user, accessToken: "token-1", refreshToken: "r1" })));

    render(
      <Provider store={store}>
        <RealtimeProvider><Probe /></RealtimeProvider>
      </Provider>,
    );
    await waitFor(() => expect(made.sockets).toHaveLength(1));
    expect(screen.getByTestId("connection-id").textContent).toBe("1");

    const [first] = made.sockets;
    act(() => first!.fire("bet:cashed_out", { betId: "b1", payout: "12.00", balance: "112.00" }));
    expect(cashed).toHaveBeenCalledWith({ betId: "b1", payout: "12.00", balance: "112.00" });

    // a token refresh reopens the socket under the same mounted provider
    act(() => store.dispatch(sessionEstablished({ user, accessToken: "token-2", refreshToken: "r2" })));
    await waitFor(() => expect(made.sockets).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId("connection-id").textContent).toBe("2"));

    const [, second] = made.sockets;
    act(() => first!.fire("bet:cashed_out", { betId: "old", payout: "99.00", balance: "999.00" }));
    expect(cashed).toHaveBeenCalledTimes(1); // detached from the old socket
    expect(first!.off).toHaveBeenCalledWith("bet:cashed_out", expect.any(Function));

    act(() => second!.fire("bet:rejected", { reason: "below minimum", code: "MIN_BET" }));
    expect(rejected).toHaveBeenCalledWith({ reason: "below minimum", code: "MIN_BET" });
    act(() => second!.fire("bet:cashed_out", { betId: "b2", payout: "20.00", balance: "120.00" }));
    expect(cashed).toHaveBeenCalledTimes(2);
  });

  it("surfaces a connection identity to screens that attach their own listeners", async () => {
    const store = configureStore({
      reducer: { session: sessionReducer, feed: feedReducer, chat: chatReducer },
    });
    act(() => store.dispatch(sessionEstablished({
      user: { id: "u1", username: "alice", role: "player" },
      accessToken: "token-1",
    })));

    render(
      <Provider store={store}>
        <RealtimeProvider><Probe /></RealtimeProvider>
      </Provider>,
    );
    await waitFor(() => expect(screen.getByTestId("connection-id").textContent).toBe("1"));
  });
});
