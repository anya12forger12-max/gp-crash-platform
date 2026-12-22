import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FEEDBACK_MOTION,
  SURFACE_MOTION,
  isFinePointer,
  matchMediaOrNull,
  prefersReducedMotion,
  type MotionPreset,
} from "../src/motion.js";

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

describe("centralized motion presets", () => {
  const presets: MotionPreset[] = ["standard", "game", "vip", "tournament", "nexus", "auth"];

  it("defines every named surface with a bounded entrance", () => {
    for (const name of presets) {
      const preset = SURFACE_MOTION[name];
      expect(preset.variants.initial).toHaveProperty("opacity", 0);
      expect(preset.variants.animate).toHaveProperty("opacity", 1);
      expect(preset.transition.duration).toBeLessThanOrEqual(0.36);
      expect(preset.transition.ease).toHaveLength(4);
    }
  });

  it("shares the same easing language with overlays and notifications", () => {
    expect(FEEDBACK_MOTION.overlayIn.duration).toBeLessThanOrEqual(0.26);
    expect(FEEDBACK_MOTION.notificationIn.ease).toEqual(SURFACE_MOTION.standard.transition.ease);
  });
});
