/**
 * Presentation helpers for the game catalog.
 *
 * The only source of catalog data is GET /v1/games. A game is never assumed to
 * exist or be playable here: routes are a fixed map of destinations that really
 * exist in the router, so an unknown code renders without a play button instead
 * of producing a dead link.
 */

import { DISCOVERY_CATEGORIES, type DiscoveryCategory } from "../../app/preferences-slice.js";

export interface CatalogGame {
  code: string;
  name: string;
  enabled: boolean;
}

export const GAME_ROUTES: Record<string, string> = {
  crash: "/crash",
  roulette: "/roulette",
  blackjack: "/blackjack",
  poker: "/poker",
  slot: "/slot",
  slots: "/slot",
};

export const CATEGORIES = ["All", ...DISCOVERY_CATEGORIES] as const;
export type GameCategory = (typeof CATEGORIES)[number];

/** Categories are derived from the game code, not invented metadata. */
export function categorize(code: string): GameCategory {
  const key = code.toLowerCase();
  if (key === "crash" || key === "aviator") return "Crash";
  if (key === "slot" || key === "slots") return "Slots";
  if (["roulette", "blackjack", "poker", "baccarat"].includes(key)) return "Table";
  if (["mines", "dice", "plinko", "limbo"].includes(key)) return "Classic";
  return "Other";
}

/** Returns only routes that are registered in the application router. */
export function gameRoute(code: string): string | null {
  return GAME_ROUTES[code.toLowerCase()] ?? null;
}

export function normalizeCode(value: string): string {
  return value.trim().toLowerCase();
}

/** Bets are the only source of "recently played". */
export function playedGameCodes(bets: ReadonlyArray<{ game?: string }>): string[] {
  const codes = bets.map((bet) => normalizeCode(bet.game ?? "")).filter(Boolean);
  return [...new Set(codes)];
}

export interface GameRecommendation {
  game: CatalogGame;
  /** Why this game is being shown. Never an outcome prediction. */
  reason: string;
}

/**
 * Transparent rule-based suggestions from data the player can see and change:
 * their starred games, their own bet history and their selected categories.
 * The game catalogue is the only source of games; nothing is invented here and
 * no claim is made about winning, payouts or "gaming intensity".
 */
export function recommendGames(
  games: ReadonlyArray<CatalogGame>,
  input: {
    favorites: ReadonlyArray<string>;
    played: ReadonlyArray<string>;
    favoriteCategories: ReadonlyArray<DiscoveryCategory>;
  },
): GameRecommendation[] {
  const favorites = new Set(input.favorites.map(normalizeCode));
  const played = new Set(input.played.map(normalizeCode));
  const categories = new Set<string>(input.favoriteCategories);

  return games
    .filter((game) => game.enabled && !favorites.has(normalizeCode(game.code)) && !played.has(normalizeCode(game.code)))
    .map((game) => {
      const category = categorize(game.code);
      const starredInCategory = games.find(
        (other) => favorites.has(normalizeCode(other.code)) && categorize(other.code) === category,
      );
      let score = 0;
      let reason = "Enabled in the live catalog and not in your recorded history.";
      if (categories.has(category)) {
        score = 3;
        reason = `Matches the ${category} category you selected in Discovery preferences.`;
      } else if (starredInCategory) {
        score = 2;
        reason = `Same category as ${starredInCategory.name}, which you starred.`;
      }
      return { game, reason, score };
    })
    .sort((a, b) => b.score - a.score || a.game.name.localeCompare(b.game.name))
    .slice(0, 6)
    .map(({ game, reason }) => ({ game, reason }));
}
