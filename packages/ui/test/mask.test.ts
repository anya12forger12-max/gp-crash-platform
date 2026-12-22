import { describe, it, expect } from "vitest";
import { maskUsername } from "../src/interactive.js";

describe("masking", () => {
  it("masks long names", () => {
    expect(maskUsername("alice")).toBe("a***e");
  });
  it("never exposes short names in full", () => {
    expect(maskUsername("ab")).toBe("a*");
    expect(maskUsername("a")).toBe("*");
    expect(maskUsername("")).toBe("***");
  });
});
