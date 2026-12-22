import { describe, it, expect } from "vitest";
import { displayName, parseMessageLimit, resolveMessageRoom } from "../src/app.js";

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

describe("chat display names", () => {
  it("masks the identity instead of storing it", () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const name = displayName(userId);
    expect(name).toMatch(/^player_[0-9a-f]{16}$/);
    expect(name).not.toContain(userId);
    // deterministic, so one player has one display name
    expect(displayName(userId)).toBe(name);
    expect(displayName("22222222-2222-4222-8222-222222222222")).not.toBe(name);
  });
});
