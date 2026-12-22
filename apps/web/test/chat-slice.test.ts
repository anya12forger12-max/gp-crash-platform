// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { chatReducer, replaced, message } from "../src/realtime/chat-slice.js";

describe("chat slice", () => {
  it("caps at 100", () => {
    let s = chatReducer(undefined, { type: "@@init" });
    for (let i = 0; i < 105; i++) {
      s = chatReducer(s, message({ id: String(i), username: "a", text: "x", at: i }));
    }
    expect(s.messages.length).toBe(100);
    expect(s.messages[0]?.id).toBe("5");
  });
  it("replaced sorts ascending", () => {
    const s = chatReducer(undefined, replaced([{ id: "2", username: "b", text: "hi", at: 2 }, { id: "1", username: "a", text: "ho", at: 1 }]));
    expect(s.messages[0]?.id).toBe("1");
  });
});
