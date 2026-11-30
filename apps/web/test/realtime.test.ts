import { describe, it, expect, beforeEach, vi } from "vitest";
import { configureStore } from "@reduxjs/toolkit";
import type { RoundSnapshotPayload } from "@gp/shared-types";

import { rootReducer } from "../src/app/store.js";
import type { FeedEntry } from "../src/realtime/feed-slice.js";
import {
  connectRealtime,
  forgetOwnBets,
  newIdempotencyKey,
  ownBetIds,
  realtimeConfig,
  type ServerToClient,
} from "../src/realtime/socket.js";
import { getApiBase, setApiBase } from "../src/api/config.js";

/**
 * Minimal socket.io stand-in. It records the order of operations so the tests
 * can assert the property that actually matters: every handler is registered
 * *before* connect() is called, because the server emits connection:ready (with
 * the feed backfill) the moment the connection is established.
 */
class FakeSocket {
  handlers = new Map<string, Array<(...args: never[]) => void>>();
  autoConnected = false;
  connectCalls = 0;
  removeAllCalled = false;
  disconnected = false;
  connectedFlag = true;
  emitted: Array<[string, unknown]> = [];
  reconnectionCalls: boolean[] = [];
  /** operations in order, for the ordering assertions */
  ops: string[] = [];
  io = {
    reconnection: (enabled?: boolean) => {
      if (typeof enabled === "boolean") this.reconnectionCalls.push(enabled);
      return this.io;
    },
  };

  on(event: string, fn: (...args: never[]) => void) {
    this.ops.push(`on:${event}`);
    const list = this.handlers.get(event) ?? [];
    list.push(fn);
    this.handlers.set(event, list);
    return this;
  }
  removeAllListeners() {
    this.removeAllCalled = true;
    this.handlers.clear();
  }
  emit(event: string, payload?: unknown) {
    this.emitted.push([event, payload]);
  }
  connect() {
    this.ops.push("connect");
    this.connectCalls++;
    this.connectedFlag = true;
  }
  disconnect() {
    this.disconnected = true;
    this.connectedFlag = false;
  }
  get connected() {
    return this.connectedFlag;
  }

  /** test helper: deliver a server event to whoever is listening */
  deliver(event: keyof ServerToClient, payload: unknown) {
    for (const fn of this.handlers.get(event) ?? []) (fn as (p: unknown) => void)(payload);
  }
}

function makeStore() {
  return configureStore({ reducer: rootReducer });
}

function connect(store: ReturnType<typeof makeStore>) {
  const created: FakeSocket[] = [];
  const factory = ((_url: string, opts: unknown) => {
    const s = new FakeSocket();
    s.ops.push(`create(autoConnect=${(opts as { autoConnect?: boolean }).autoConnect})`);
    created.push(s);
    return s;
  }) as unknown as typeof import("socket.io-client").io;
  const conn = connectRealtime({
    url: "http://rt",
    getState: store.getState,
    dispatch: store.dispatch,
    factory,
  });
  return { conn, socket: created[0]!, store };
}

describe("connect ordering", () => {
  it("creates the socket with autoConnect off so handlers land first", () => {
    const store = makeStore();
    const { socket } = connect(store);
    expect(socket.ops[0]).toBe("create(autoConnect=false)");
  });

  it("registers every handler before it connects", () => {
    const store = makeStore();
    const { socket } = connect(store);
    const connectIdx = socket.ops.indexOf("connect");
    expect(connectIdx).toBeGreaterThan(0);
    // the greeting carries the feed backfill; if it is registered after connect
    // the client silently renders an empty feed on join
    for (const required of ["connection:ready", "round:start", "round:tick", "round:crash", "round:snapshot", "feed:all_bets", "feed:live_wins", "wallet:update", "server:ping", "server:reconnect", "session:revoked"]) {
      const idx = socket.ops.indexOf(`on:${required}`);
      expect(idx, `${required} must be registered before connect`).toBeGreaterThanOrEqual(0);
      expect(idx, `${required} must be registered before connect`).toBeLessThan(connectIdx);
    }
  });

  it("connects exactly once", () => {
    const store = makeStore();
    const { socket } = connect(store);
    expect(socket.connectCalls).toBe(1);
  });

  it("removes listeners and disconnects on close, so a reconnect cannot double-register", () => {
    const store = makeStore();
    const { conn } = connect(store);
    conn.close();
    const s = conn.socket as unknown as FakeSocket;
    expect(s.removeAllCalled).toBe(true);
    expect(s.disconnected).toBe(true);
  });
});

describe("feed wiring", () => {
  let store: ReturnType<typeof makeStore>;
  beforeEach(() => {
    store = makeStore();
    forgetOwnBets();
  });

  it("backfills from the greeting payload", () => {
    const { socket } = connect(store);
    const now = Date.now();
    const feed: FeedEntry[] = [
      { username: "player_a", amount: "5", game: "crash", at: now },
      { username: "player_b", amount: "10", payout: "30", multiplier: "3", game: "crash", at: now - 1000 },
    ];
    socket.deliver("connection:ready", { userId: "u", heartbeatMs: 25000, feed });

    const state = store.getState().feed;
    expect(state.status).toBe("connected");
    expect(state.all).toHaveLength(2);
    // newest first regardless of arrival order
    expect(state.all[0]!.amount).toBe("5");
    // live wins are derived from the backfill so a mid-round join is not empty
    expect(state.wins).toHaveLength(1);
    expect(state.wins[0]!.payout).toBe("30");
  });

  it("prepends a new bet and keeps the list bounded", () => {
    const { socket } = connect(store);
    socket.deliver("connection:ready", { userId: "u", heartbeatMs: 1, feed: [] });
    for (let i = 0; i < 260; i++) {
      socket.deliver("feed:all_bets", { username: `player_${i}`, amount: String(i), game: "crash", at: i });
    }
    const { all } = store.getState().feed;
    expect(all.length).toBeLessThanOrEqual(200);
    expect(all[0]!.amount).toBe("259");
  });

  it("appends a live win", () => {
    const { socket } = connect(store);
    socket.deliver("feed:live_wins", { username: "player_x", amount: "10", payout: "25", multiplier: "2.5", game: "crash", at: 1 });
    expect(store.getState().feed.wins).toHaveLength(1);
  });

  it("clears the feed when a new round starts", () => {
    const { socket } = connect(store);
    socket.deliver("connection:ready", { userId: "u", heartbeatMs: 1, feed: [{ username: "p", amount: "1", game: "crash", at: 1 }] });
    socket.deliver("feed:all_bets", { username: "p", amount: "2", game: "crash", at: 2 });
    expect(store.getState().feed.all.length).toBeGreaterThan(0);

    socket.deliver("round:start", { roundId: "r2", startedAt: new Date().toISOString() });
    const { all, wins, mine } = store.getState().feed;
    expect(all).toHaveLength(0);
    expect(wins).toHaveLength(0);
    expect(mine).toHaveLength(0);
  });

  it("updates the round from server events", () => {
    const { socket } = connect(store);
    socket.deliver("round:start", { roundId: "r1", startedAt: new Date().toISOString() });
    expect(store.getState().session.crash.status).toBe("running");

    socket.deliver("round:tick", { roundId: "r1", multiplier: "1.87", elapsedMs: 5000 });
    expect(store.getState().session.crash.multiplier).toBeCloseTo(1.87);

    socket.deliver("round:crash", { roundId: "r1", crashPoint: "2.40" });
    expect(store.getState().session.crash.status).toBe("crashed");
    expect(store.getState().session.crash.crashPoint).toBeCloseTo(2.4);
  });

  it("does not let a tick clobber the authoritative start time", () => {
    const { socket } = connect(store);
    const startedAtIso = "2026-09-27T10:00:00.000Z";
    socket.deliver("round:start", { roundId: "r1", startedAt: startedAtIso });
    const before = store.getState().session.crash.startedAt;

    // the wire format for a tick carries no startedAt
    socket.deliver("round:tick", { roundId: "r1", multiplier: "1.5", elapsedMs: 1000 });
    expect(store.getState().session.crash.startedAt).toBe(before);
  });

  it("ignores a tick for a stale round", () => {
    const { socket } = connect(store);
    socket.deliver("round:start", { roundId: "r-current", startedAt: new Date().toISOString() });
    socket.deliver("round:tick", { roundId: "r-current", multiplier: "2.00", elapsedMs: 100 });
    socket.deliver("round:tick", { roundId: "r-old", multiplier: "9.99", elapsedMs: 100 });
    expect(store.getState().session.crash.multiplier).toBeCloseTo(2.0);
  });

  it("tracks a placed bet as one of mine, then drops it on cashout", () => {
    const { socket } = connect(store);
    socket.deliver("bet:accepted", { betId: "b1", amount: "10", balance: "90" });
    expect(store.getState().feed.mine).toHaveLength(1);
    expect(ownBetIds()).toContain("b1");

    socket.deliver("bet:cashed_out", { betId: "b1", payout: "25", balance: "115" });
    expect(store.getState().feed.mine).toHaveLength(0);
    expect(ownBetIds()).not.toContain("b1");
  });

  it("applies the balance from wallet:update", () => {
    const { socket } = connect(store);
    socket.deliver("wallet:update", { balance: "123.45" });
    expect(store.getState().session.balance).toBe("123.45");
  });

  it("replaces stale round, bets and history from the reconnect snapshot", () => {
    const { socket } = connect(store);
    socket.deliver("round:start", { roundId: "old", startedAt: new Date().toISOString() });
    socket.deliver("bet:accepted", { betId: "stale", amount: "5", balance: "95" });
    socket.deliver("round:crash", { roundId: "old", crashPoint: "9.99" });

    const payload: RoundSnapshotPayload = {
      roundId: "fresh",
      status: "running",
      serverSeedHash: "c".repeat(64),
      startedAt: "2026-11-27T10:00:00.000Z",
      multiplier: "1.33",
      balance: "80.25",
      myBets: [{ betId: "live", roundId: "fresh", amount: "20", autoCashout: null, status: "placed", clientSeed: "c1", nonce: 4 }],
      recentHistory: [
        { roundId: "settled-1", status: "settled", crashPoint: "2.40", serverSeedHash: "d".repeat(64) },
        { roundId: "waiting-1", status: "waiting", serverSeedHash: "e".repeat(64) },
      ],
      limits: { minBet: "1", maxBet: "1000", maxPayout: "1000", autoCashoutMin: "1.01", autoCashoutMax: "1000" },
    };
    socket.deliver("round:snapshot", payload);

    const { session, feed } = store.getState();
    expect(session.crash.roundId).toBe("fresh");
    expect(session.crash.status).toBe("running");
    expect(session.crash.multiplier).toBeCloseTo(1.33);
    // the old crash point must not survive the replace
    expect(session.crash.crashPoint).toBeUndefined();
    expect(session.crash.serverSeedHash).toBe("c".repeat(64));
    expect(session.balance).toBe("80.25");
    expect(session.recentRounds).toEqual([{ roundId: "settled-1", crashPoint: 2.4, serverSeedHash: "d".repeat(64) }]);
    expect(session.recentCrashPoints).toEqual([2.4]);
    expect(feed.mine.map((b) => b.betId)).toEqual(["live"]);
    expect(ownBetIds()).toEqual(["live"]);
  });

  it("surfaces a bet rejection", () => {
    const { socket } = connect(store);
    socket.deliver("bet:rejected", { reason: "bets only accepted in WAITING", code: "BET_WINDOW_CLOSED" });
    expect(store.getState().feed.lastRejection).toBe("bets only accepted in WAITING");
  });

  it("clears a stale rejection once reconnected", () => {
    const { socket } = connect(store);
    socket.deliver("bet:rejected", { reason: "nope" });
    socket.deliver("connection:ready", { userId: "u", heartbeatMs: 1, feed: [] });
    expect(store.getState().feed.lastRejection).toBeNull();
  });

  it("marks itself disconnected so the UI can say so", () => {
    const { socket } = connect(store);
    socket.deliver("disconnect", undefined as never);
    expect(store.getState().feed.status).toBe("disconnected");
  });
});

describe("heartbeat keep-alive", () => {
  it("answers every server:ping with app:ping so an idle socket is not dropped as stale", () => {
    const store = makeStore();
    const { socket } = connect(store);

    // The server emits server:ping each HEARTBEAT_MS and disconnects any socket
    // with no client traffic for STALE_SOCKET_MS. Emitting app:ping only on
    // connect left the crash screen "Reconnecting" after a minute of watching a
    // round, and betting was refused until the player reloaded.
    const pingsBefore = socket.emitted.filter(([event]) => event === "app:ping").length;
    socket.deliver("server:ping", { at: 1 });
    socket.deliver("server:ping", { at: 2 });
    const pingsAfter = socket.emitted.filter(([event]) => event === "app:ping").length;

    expect(pingsAfter).toBe(pingsBefore + 2);
    expect(socket.emitted.at(-1)?.[0]).toBe("app:ping");
  });
});

describe("session lifecycle frames", () => {
  it("forgets every user-scoped slice and stops reconnecting on session:revoked", () => {
    const store = makeStore();
    const { socket } = connect(store);
    forgetOwnBets();
    store.dispatch({ type: "session/sessionEstablished", payload: {
      user: { id: "u1", username: "alice", role: "player" }, accessToken: "t", refreshToken: "r",
    } });
    store.dispatch({ type: "session/balanceUpdated", payload: "123.45" });
    socket.deliver("bet:accepted", { betId: "b1", amount: "10", balance: "90" });
    store.dispatch({ type: "chat/message", payload: { id: "c1", username: "alice", text: "hi", at: 1 } });
    store.dispatch({ type: "notification/added", payload: {
      id: "n1", type: "system", title: "Old", body: "previous user", at: 1, read: false,
    } });

    socket.deliver("session:revoked", {});

    const state = store.getState();
    expect(state.session.status).toBe("anonymous");
    expect(state.session.user).toBeNull();
    expect(state.session.accessToken).toBeNull();
    expect(state.session.balance).toBe("0");
    expect(state.session.recentRounds).toEqual([]);
    expect(state.feed.mine).toEqual([]);
    expect(state.chat.messages).toEqual([]);
    expect(state.notification.items).toEqual([]);
    expect(ownBetIds()).toEqual([]);
    expect(socket.reconnectionCalls.at(-1)).toBe(false);
    expect(socket.disconnected).toBe(true);
    expect(state.session.lastError).toMatch(/revoked/i);
  });

  it("re-enables reconnection and clears stale round state on server:reconnect", () => {
    const store = makeStore();
    const { socket } = connect(store);
    socket.reconnectionCalls.length = 0;
    socket.connectedFlag = false;
    store.dispatch({ type: "session/roundSnapshot", payload: { roundId: "old", status: "running", multiplier: 9 } });
    socket.deliver("bet:accepted", { betId: "old-bet", amount: "5", balance: "95" });

    socket.deliver("server:reconnect", {});

    const state = store.getState();
    expect(socket.reconnectionCalls).toEqual([true]);
    expect(socket.connectCalls).toBe(2);
    expect(socket.emitted.some(([event]) => event === "app:ping")).toBe(true);
    expect(state.session.crash.roundId).toBe("");
    expect(state.session.crash.multiplier).toBe(1);
    expect(state.feed.mine).toEqual([]);
    expect(ownBetIds()).toEqual([]);
  });
});

describe("idempotency keys", () => {
  it("are unique per bet attempt", () => {
    const keys = new Set(Array.from({ length: 500 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(500);
  });

  it("are UUIDv4 so the protocol replay and canonical fallback share one wallet key", () => {
    expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
});

describe("realtime gateway origin", () => {
  it("follows the shared runtime gateway, not a stale build-time socket URL", () => {
    const original = getApiBase();
    vi.stubEnv("VITE_REALTIME_URL", "https://stale.example.test");
    try {
      expect(setApiBase("https://runtime.example.test")).toBe(true);
      expect(realtimeConfig.url).toBe("https://runtime.example.test");
      setApiBase("https://moved.example.test");
      // The getter must read the current value, not the one captured at connect.
      expect(realtimeConfig.url).toBe("https://moved.example.test");
    } finally {
      setApiBase(original);
      vi.unstubAllEnvs();
    }
  });
});
