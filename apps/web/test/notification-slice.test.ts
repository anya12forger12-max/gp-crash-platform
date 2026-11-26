import { describe, it, expect } from "vitest";
import notificationReducer, {
  added,
  read,
  readAll,
  cleared,
  replaced,
  typeToggled,
} from "../src/realtime/notification-slice.js";
import type { AppNotification } from "../src/realtime/notification-slice.js";

const now = Date.now();

function makeNotification(overrides: Partial<AppNotification> = {}): AppNotification {
  return {
    id: `n-${Math.random().toString(36).slice(2)}`,
    type: "bet.accepted",
    title: "Bet accepted",
    body: "Your bet was accepted",
    at: now,
    read: false,
    ...overrides,
  };
}

describe("notification slice", () => {
  it("adds new notifications and bumps unread count", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification()));
    state = notificationReducer(state, added(makeNotification()));
    expect(state.items.length).toBe(2);
    expect(state.unreadCount).toBe(2);
  });

  it("marks a single notification as read", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ id: "n1" })));
    state = notificationReducer(state, added(makeNotification({ id: "n2" })));
    expect(state.unreadCount).toBe(2);
    state = notificationReducer(state, read({ id: "n1" }));
    expect(state.items.find((i) => i.id === "n1")?.read).toBe(true);
    expect(state.unreadCount).toBe(1);
  });

  it("does not double-decrement when reading an already-read notification", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ id: "n1", read: true })));
    expect(state.unreadCount).toBe(0);
    state = notificationReducer(state, read({ id: "n1" }));
    expect(state.unreadCount).toBe(0);
  });

  it("marks all notifications as read", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ id: "n1" })));
    state = notificationReducer(state, added(makeNotification({ id: "n2" })));
    state = notificationReducer(state, readAll());
    expect(state.items.every((i) => i.read)).toBe(true);
    expect(state.unreadCount).toBe(0);
  });

  it("clears all notifications", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ id: "n1" })));
    state = notificationReducer(state, cleared());
    expect(state.items.length).toBe(0);
    expect(state.unreadCount).toBe(0);
  });

  it("replaces the list on backfill", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ id: "old" })));
    state = notificationReducer(
      state,
      replaced([makeNotification({ id: "new1" }), makeNotification({ id: "new2" })])
    );
    expect(state.items.length).toBe(2);
    expect(state.items.map((i) => i.id)).toEqual(["new1", "new2"]);
    expect(state.unreadCount).toBe(2);
  });

  it("caps at MAX_NOTIFICATIONS", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    for (let i = 0; i < 205; i++) {
      state = notificationReducer(state, added(makeNotification({ id: `n-${i}` })));
    }
    expect(state.items.length).toBe(200);
    expect(state.items[0]?.id).toBe("n-204");
  });

  it("does not bump unread count for read notifications", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, added(makeNotification({ read: true })));
    expect(state.unreadCount).toBe(0);
  });

  it("drops muted types at the boundary and restores them when unmuted", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, typeToggled("bet.rejected"));
    expect(state.mutedTypes).toEqual(["bet.rejected"]);

    state = notificationReducer(state, added(makeNotification({ id: "n1", type: "bet.accepted" })));
    state = notificationReducer(state, added(makeNotification({ id: "n2", type: "bet.rejected" })));
    expect(state.items.map((i) => i.id)).toEqual(["n1"]);
    expect(state.unreadCount).toBe(1);

    state = notificationReducer(state, typeToggled("bet.rejected"));
    expect(state.mutedTypes).toEqual([]);
    state = notificationReducer(state, added(makeNotification({ id: "n3", type: "bet.rejected" })));
    expect(state.items.map((i) => i.id)).toEqual(["n3", "n1"]);
  });

  it("filters muted types from a backfill as well", () => {
    let state = notificationReducer(undefined, { type: "@@init" });
    state = notificationReducer(state, typeToggled("wallet.update"));
    state = notificationReducer(
      state,
      replaced([
        makeNotification({ id: "n1", type: "wallet.update" }),
        makeNotification({ id: "n2", type: "system" }),
      ]),
    );
    expect(state.items.map((i) => i.id)).toEqual(["n2"]);
    expect(state.unreadCount).toBe(1);
  });
});
