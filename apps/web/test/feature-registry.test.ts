import { describe, it, expect } from "vitest";
import {
  FEATURE_REGISTRY,
  SIDEBAR_GROUPS,
  searchFeatures,
  featureById,
  featuresByCategory,
} from "../src/app/feature-registry.js";
import { isRegisteredRoute } from "../src/features/command/command-registry.js";

describe("feature registry", () => {
  it("registers a command for every feature route", () => {
    for (const feature of FEATURE_REGISTRY) {
      expect(isRegisteredRoute(feature.route), `no command for ${feature.route}`).toBe(true);
    }
  });

  it("groups features into ordered sidebar groups", () => {
    expect(SIDEBAR_GROUPS.map((g) => g.title)).toEqual([
      "Overview",
      "Games",
      "Account",
      "Trust",
      "Info",
    ]);
    for (const group of SIDEBAR_GROUPS) {
      for (const feature of group.features) {
        expect(feature.category).toBe(group.title);
      }
    }
  });

  it("finds a feature by id", () => {
    expect(featureById("wallet")?.route).toBe("/wallet");
    expect(featureById("does-not-exist")).toBeUndefined();
  });

  it("filters by category", () => {
    const games = featuresByCategory("Games");
    expect(games.some((f) => f.id === "crash")).toBe(true);
    expect(games.some((f) => f.id === "wallet")).toBe(false);
  });

  it("searches by keyword and label", () => {
    expect(searchFeatures("wallet").map((f) => f.id)).toContain("wallet");
    expect(searchFeatures("fairness").map((f) => f.id)).toContain("fairness");
    expect(searchFeatures("zzzz-not-a-feature")).toHaveLength(0);
  });

  it("covers the main destinations", () => {
    const ids = new Set(FEATURE_REGISTRY.map((f) => f.id));
    for (const id of ["dashboard", "discover", "crash", "wallet", "history", "profile", "settings", "notifications", "fairness", "responsible-gaming", "support", "vip", "rewards", "promotions", "referral", "progression", "personalization", "command-center"]) {
      expect(ids.has(id), `missing registry entry ${id}`).toBe(true);
    }
  });
});
