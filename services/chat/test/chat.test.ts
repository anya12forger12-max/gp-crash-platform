import { describe, it, expect } from "vitest";
import { parseMessageLimit, resolveMessageRoom } from "../src/app.js";

describe("chat room binding", () => {
  it("uses the URL room when the body omits it", () => {
    expect(resolveMessageRoom("lobby", undefined)).toBe("lobby");
  });

  it("accepts a body room only when it agrees with the URL", () => {
    expect(resolveMessageRoom("lobby", "lobby")).toBe("lobby");
  });

  it("rejects a body room that would inject into another room", () => {
    expect(resolveMessageRoom("lobby", "admin")).toBeNull();
  });
});

describe("chat message limit", () => {
  it("defaults to 50 and clamps large pages to 100", () => {
    expect(parseMessageLimit(undefined)).toEqual({ ok: true, limit: 50 });
    expect(parseMessageLimit("500")).toEqual({ ok: true, limit: 100 });
  });

  it("rejects negative, fractional and non-numeric values instead of reading everything", () => {
    for (const raw of ["-1", "0", "1.5", "abc", ""]) {
      expect(parseMessageLimit(raw)).toEqual({ ok: false });
    }
  });
});
