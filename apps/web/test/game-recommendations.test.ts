import { describe, it, expect } from "vitest";
import { recommendGames, type CatalogGame } from "../src/features/discover/game-catalog.js";

const catalog: CatalogGame[] = [
  { code: "crash", name: "Crash", enabled: true },
  { code: "roulette", name: "Roulette", enabled: true },
  { code: "blackjack", name: "Blackjack", enabled: true },
  { code: "slot", name: "Slot", enabled: true },
  { code: "poker", name: "Poker", enabled: false },
];

describe("transparent game recommendations", () => {
  it("never suggests a game the player played, starred, or that is disabled", () => {
    const result = recommendGames(catalog, {
      favorites: ["crash"],
      played: ["roulette"],
      favoriteCategories: [],
    });
    const codes = result.map((r) => r.game.code);
    expect(codes).not.toContain("crash");
    expect(codes).not.toContain("roulette");
    expect(codes).not.toContain("poker");
  });

  it("explains every suggestion using only data the player chose or recorded", () => {
    const result = recommendGames(catalog, {
      favorites: ["crash"],
      played: [],
      favoriteCategories: ["Table"],
    });
    expect(result.length).toBeGreaterThan(0);
    for (const item of result) {
      expect(item.reason.length).toBeGreaterThan(10);
      expect(item.reason).not.toMatch(/win|profit|payout|guarantee/i);
    }
    const table = result.find((r) => r.game.code === "blackjack");
    expect(table?.reason).toContain("Table");
  });

  it("uses the starred game name when no category was explicitly selected", () => {
    const result = recommendGames(catalog, {
      favorites: ["roulette"],
      played: [],
      favoriteCategories: [],
    });
    expect(result.find((r) => r.game.code === "roulette")).toBeUndefined();
    const table = result.find((r) => r.game.code === "blackjack");
    expect(table?.reason).toContain("Roulette");
  });

  it("still suggests from the live catalog with no preferences, without claiming an outcome", () => {
    const result = recommendGames(catalog, { favorites: [], played: [], favoriteCategories: [] });
    expect(result.map((r) => r.game.code)).toEqual(["blackjack", "crash", "roulette", "slot"]);
    expect(result.every((r) => r.reason.includes("not in your recorded history"))).toBe(true);
  });
});
