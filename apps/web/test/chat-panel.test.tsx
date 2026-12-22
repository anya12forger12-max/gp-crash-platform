// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter } from "react-router-dom";

import { ChatPanel } from "../src/features/chat/chat-panel.js";
import { chatReducer } from "../src/realtime/chat-slice.js";

const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  return {
    connected: true,
    emit: vi.fn(),
    on(event: string, fn: (payload: unknown) => void) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    off(event: string, fn: (payload: unknown) => void) {
      handlers.set(event, (handlers.get(event) ?? []).filter((handler) => handler !== fn));
    },
    receive(event: string, payload: unknown) {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
  };
});

vi.mock("../src/realtime/socket.js", () => ({ realtimeSocket: () => socketMock }));

function renderChat() {
  const store = configureStore({ reducer: { chat: chatReducer } });
  return render(
    <Provider store={store}>
      <MemoryRouter><ChatPanel /></MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  socketMock.connected = true;
});
afterEach(() => cleanup());

describe("Aviator chat panel", () => {
  it("renders the composer in an empty room and sends the first message", () => {
    renderChat();
    expect(screen.getByText("No messages yet")).toBeTruthy();
    const input = screen.getByLabelText("Chat message");
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(socketMock.emit).toHaveBeenCalledWith("chat:send", { message: "hello" });
  });

  it("inserts emoji without exceeding the character limit", () => {
    renderChat();
    const input = screen.getByLabelText("Chat message") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "nice" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose emoji" }));
    fireEvent.click(screen.getByRole("button", { name: "Insert 😀" }));
    expect(input.value).toBe("nice😀");
  });

  it("shows concise feedback when the server rate limits chat", async () => {
    renderChat();
    socketMock.receive("bet:rejected", { code: "RATE_LIMITED" });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Slow down a little."));
  });
});
