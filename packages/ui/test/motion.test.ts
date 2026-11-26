import { afterEach, describe, expect, it, vi } from "vitest";

import { isFinePointer, matchMediaOrNull, prefersReducedMotion } from "../src/motion.js";

describe("motion media queries", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns safe defaults when matchMedia is unavailable", () => {
    vi.stubGlobal("window", {});
    expect(matchMediaOrNull("(prefers-reduced-motion: reduce)")).toBeNull();
    expect(prefersReducedMotion()).toBe(false);
    expect(isFinePointer()).toBe(false);
  });

  it("reads the query result when matchMedia exists", () => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("window", { matchMedia });
    expect(prefersReducedMotion()).toBe(true);
    expect(isFinePointer()).toBe(false);
    expect(matchMedia).toHaveBeenCalledTimes(2);
  });
});
