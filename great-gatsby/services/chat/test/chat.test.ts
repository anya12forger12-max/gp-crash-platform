import { describe, it, expect } from "vitest";
import { resolveMessageRoom } from "../src/app.js";

describe("chat room authority", () => {
  it("uses the URL room when the body omits it", () => {
    expect(resolveMessageRoom("lobby", undefined)).toBe("lobby");
  });

  it("accepts a body that agrees with the URL", () => {
    expect(resolveMessageRoom("lobby", "lobby")).toBe("lobby");
  });

  it("rejects a body that tries to retarget the message", () => {
    expect(resolveMessageRoom("lobby", "vip")).toBeNull();
  });
});
