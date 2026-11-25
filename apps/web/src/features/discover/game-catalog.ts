/**
 * Presentation helpers for the game catalog.
 *
 * The only source of catalog data is GET /v1/games. A game is never assumed to
 * exist or be playable here: routes are a fixed map of destinations that really
 * exist in the router, so an unknown code renders without a play button instead
 * of producing a dead link.
 */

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

export const CATEGORIES = ["All", "Crash", "Table", "Slots", "Classic", "Other"] as const;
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

/** Bets are the only source of "recently played" and recommendations. */
export function playedGameCodes(bets: ReadonlyArray<{ game?: string }>): string[] {
  const codes = bets.map((bet) => normalizeCode(bet.game ?? "")).filter(Boolean);
  return [...new Set(codes)];
}
