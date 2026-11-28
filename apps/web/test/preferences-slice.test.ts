import { describe, it, expect } from "vitest";
import {
  parseStoredPreferences,
  preferencesReducer,
  favoriteToggled,
  categoryMuteToggled,
  commandUsed,
  favoriteCategoryToggled,
  recommendationsToggled,
  preferencesHydrated,
  preferencesReset,
} from "../src/app/preferences-slice.js";

describe("player preferences (local only)", () => {
  it("toggles favorites without duplicates", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    s = preferencesReducer(s, favoriteToggled("CRASH"));
    expect(s.favorites).toEqual(["crash"]);
    s = preferencesReducer(s, favoriteToggled("crash"));
    expect(s.favorites).toEqual([]);
  });

  it("rejects invalid game codes and categories at the reducer boundary", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    s = preferencesReducer(s, favoriteToggled("../../etc/passwd"));
    s = preferencesReducer(s, categoryMuteToggled("admin" as "bets"));
    expect(s.favorites).toEqual([]);
    expect(s.mutedCategories).toEqual([]);
  });

  it("keeps only known notification categories and valid command ids", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    s = preferencesReducer(s, categoryMuteToggled("wallet"));
    s = preferencesReducer(s, commandUsed("open-wallet"));
    s = preferencesReducer(s, commandUsed("open-wallet"));
    expect(s.mutedCategories).toEqual(["wallet"]);
    expect(s.recentCommands).toEqual(["open-wallet"]);
  });

  it("validates persisted JSON before it reaches the store", () => {
    expect(
      parseStoredPreferences('{"favorites":["crash","../../etc"],"mutedCategories":["wallet","root"],"recentCommands":["open-wallet","x<script>"],"favoriteCategories":["Table","admin"],"showRecommendations":false}'),
    ).toEqual({
      favorites: ["crash"],
      mutedCategories: ["wallet"],
      recentCommands: ["open-wallet"],
      favoriteCategories: ["Table"],
      showRecommendations: false,
    });
    expect(parseStoredPreferences("not json")).toBeNull();
    expect(parseStoredPreferences(null)).toBeNull();
  });

  it("hydration is sanitised too, and reset returns to the default state", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    s = preferencesReducer(s, preferencesHydrated({
      favorites: ["slot", "bad code"],
      mutedCategories: ["bets"],
      recentCommands: ["open-lobby"],
      favoriteCategories: ["Slots", "admin"],
      showRecommendations: false,
    }));
    expect(s.favorites).toEqual(["slot"]);
    expect(s.favoriteCategories).toEqual(["Slots"]);
    expect(s.showRecommendations).toBe(false);
    s = preferencesReducer(s, preferencesReset());
    expect(s).toEqual({
      favorites: [],
      mutedCategories: [],
      recentCommands: [],
      favoriteCategories: [],
      showRecommendations: true,
    });
  });

  it("toggles explicit interests and suggestions without inferring anything", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    s = preferencesReducer(s, favoriteCategoryToggled("Table"));
    s = preferencesReducer(s, favoriteCategoryToggled("Table"));
    expect(s.favoriteCategories).toEqual([]);
    s = preferencesReducer(s, favoriteCategoryToggled("admin" as "Table"));
    expect(s.favoriteCategories).toEqual([]);
    s = preferencesReducer(s, recommendationsToggled(false));
    expect(s.showRecommendations).toBe(false);
    s = preferencesReducer(s, recommendationsToggled(true as boolean));
    expect(s.showRecommendations).toBe(true);
  });

  it("bounds recent commands so storage cannot grow without limit", () => {
    let s = preferencesReducer(undefined, { type: "@@init" });
    for (let i = 0; i < 20; i += 1) s = preferencesReducer(s, commandUsed(`command-${i}`));
    expect(s.recentCommands).toHaveLength(8);
  });
});
