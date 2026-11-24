import { describe, it, expect } from "vitest";
import { resolveMessageRoom } from "../src/app.js";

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
