import { describe, it, expect, beforeEach } from "vitest";
import {
  hasCompletedOnboarding,
  markOnboardingComplete,
  restartOnboarding,
  ONBOARDING_SEEN_KEY,
} from "../src/features/onboarding/onboarding-screen.js";

describe("onboarding persistence", () => {
  beforeEach(() => {
    globalThis.localStorage?.clear();
  });

  it("is not completed initially", () => {
    expect(hasCompletedOnboarding()).toBe(false);
  });

  it("marks completion when the player finishes", () => {
    expect(hasCompletedOnboarding()).toBe(false);
    markOnboardingComplete();
    expect(hasCompletedOnboarding()).toBe(true);
  });

  it("restart removes the flag", () => {
    markOnboardingComplete();
    restartOnboarding();
    expect(hasCompletedOnboarding()).toBe(false);
    expect(globalThis.localStorage?.getItem(ONBOARDING_SEEN_KEY)).toBeNull();
  });
});
