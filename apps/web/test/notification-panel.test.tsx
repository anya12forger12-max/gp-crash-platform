// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { NotificationPanel } from "../src/components/notification-panel.js";
import { notificationAdded, notificationReducer } from "../src/app/store.js";

beforeAll(() => {
  // jsdom has no layout; the dialog focus hook filters controls by rects.
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ width: 10, height: 10 }],
  });
});

afterEach(cleanup);

function makeStore() {
  return configureStore({ reducer: { notification: notificationReducer } });
}

function renderPanel(store: ReturnType<typeof makeStore>) {
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <NotificationPanel open onClose={vi.fn()} />
      </MemoryRouter>
    </Provider>,
  );
}

function notification(id: string, type: "bet.rejected" | "system" = "system") {
  return {
    id,
    type,
    title: type === "system" ? "System" : "Bet rejected",
    body: "test notification",
    at: Date.now(),
    read: false,
  };
}

describe("notification panel actions", () => {
  it("clears the whole list and resets the unread count", () => {
    const store = makeStore();
    store.dispatch(notificationAdded(notification("n1")));
    store.dispatch(notificationAdded(notification("n2", "bet.rejected")));
    expect(store.getState().notification.unreadCount).toBe(2);

    renderPanel(store);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    expect(store.getState().notification.items).toEqual([]);
    expect(store.getState().notification.unreadCount).toBe(0);
    expect(screen.getByText("No notifications")).toBeTruthy();
  });

  it("toggles a local type preference without touching the server", () => {
    const store = makeStore();
    renderPanel(store);

    fireEvent.click(screen.getByRole("button", { name: /Notification preferences/ }));
    const toggle = screen.getByLabelText("Bet rejected") as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);
    expect(store.getState().notification.mutedTypes).toEqual(["bet.rejected"]);
    store.dispatch(notificationAdded(notification("muted", "bet.rejected")));
    expect(store.getState().notification.items).toEqual([]);

    fireEvent.click(screen.getByLabelText("Bet rejected"));
    expect(store.getState().notification.mutedTypes).toEqual([]);
    store.dispatch(notificationAdded(notification("visible", "bet.rejected")));
    expect(store.getState().notification.items.map((n) => n.id)).toEqual(["visible"]);
  });
});
