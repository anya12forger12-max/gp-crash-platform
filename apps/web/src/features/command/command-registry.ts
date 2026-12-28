/**
 * Command registry for the Neo-Cyberpunk AI Command Center.
 *
 * "Intelligence" here is deliberately honest: it is a deterministic, local
 * phrase matcher over a fixed registry. It does not call an LLM, does not guess
 * routes, and can never navigate somewhere that is not in this list. Every
 * phrase below maps to a route that exists in apps/web/src/app/router.tsx.
 */

import { FEATURE_REGISTRY } from "../../app/feature-registry.js";

export const COMMAND_CATEGORIES = ["Navigate", "Discover", "Account", "Play"] as const;
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number];

export interface CommandDefinition {
  id: string;
  label: string;
  description: string;
  category: CommandCategory;
  /** Normalised phrases that resolve exactly to this command. */
  phrases: string[];
  /** Extra words used only for fuzzy suggestion scoring. */
  keywords: string[];
  /** Static in-app route. User input never becomes a route. */
  route: string;
}

const BASE_COMMANDS: readonly CommandDefinition[] = [
  {
    id: "open-lobby",
    label: "Open game lobby",
    description: "Go to your personal lobby and the games floor.",
    category: "Navigate",
    phrases: ["open game lobby", "game lobby", "lobby", "open lobby", "home", "go home"],
    keywords: ["games", "floor", "main", "start"],
    route: "/",
  },
  {
    id: "featured-games",
    label: "Show featured games",
    description: "Browse featured experiences and the full game library.",
    category: "Discover",
    phrases: ["show featured games", "featured games", "featured", "show games", "discover games", "discover"],
    keywords: ["browse", "find", "library", "new"],
    route: "/discover",
  },
  {
    id: "open-profile",
    label: "Open my profile",
    description: "View your digital identity and recorded milestones.",
    category: "Account",
    phrases: ["open my profile", "my profile", "profile", "open profile", "identity"],
    keywords: ["account", "username", "avatar", "achievements"],
    route: "/profile",
  },
  {
    id: "view-rewards",
    label: "View rewards",
    description: "Check VIP rakeback and loyalty coins you have actually earned.",
    category: "Account",
    phrases: ["view rewards", "rewards", "my rewards", "show rewards", "rakeback"],
    keywords: ["loyalty", "coins", "claim", "bonus"],
    route: "/rewards",
  },
  {
    id: "open-vip",
    label: "Open VIP lounge",
    description: "Open the VIP club and your tier progress.",
    category: "Navigate",
    phrases: ["open vip lounge", "vip lounge", "vip", "vip club", "open vip"],
    keywords: ["tier", "loyalty", "status", "penthouse"],
    route: "/vip",
  },
  {
    id: "open-wallet",
    label: "Open wallet",
    description: "View demo credit balance, transactions and payments.",
    category: "Account",
    phrases: ["open wallet", "wallet", "my wallet", "balance", "demo credits"],
    keywords: ["credits", "transactions", "history", "balance"],
    route: "/wallet",
  },
  {
    id: "view-promotions",
    label: "View promotions",
    description: "See currently available offers in this demo environment.",
    category: "Discover",
    phrases: ["view promotions", "promotions", "promos", "offers", "show promotions"],
    keywords: ["deals", "campaigns", "bonuses"],
    route: "/promotions",
  },
  {
    id: "open-settings",
    label: "Open settings",
    description: "Manage theme, language, sessions and account security.",
    category: "Account",
    phrases: ["open settings", "settings", "preferences", "open preferences"],
    keywords: ["security", "theme", "language", "logout"],
    route: "/settings",
  },
  {
    id: "open-command-center",
    label: "Open command center",
    description: "Return to the personal AI-inspired command dashboard.",
    category: "Navigate",
    phrases: ["open command center", "command center", "dashboard", "open dashboard", "command"],
    keywords: ["home", "overview", "status"],
    route: "/command",
  },
  {
    id: "show-favorites",
    label: "Show favorite games",
    description: "Open the games you starred yourself.",
    category: "Discover",
    phrases: ["show favorite games", "favorites", "favourites", "my favorites", "starred"],
    keywords: ["saved", "liked", "games"],
    route: "/favorites",
  },
  {
    id: "view-history",
    label: "View bet history",
    description: "Review your recorded bets and their outcomes.",
    category: "Navigate",
    phrases: ["view bet history", "history", "bet history", "my bets", "activity"],
    keywords: ["past", "rounds", "records", "timeline"],
    route: "/history",
  },
  {
    id: "view-notifications",
    label: "View notifications",
    description: "Open the notification center and its preferences.",
    category: "Account",
    phrases: ["view notifications", "notifications", "alerts", "inbox"],
    keywords: ["messages", "unread", "events"],
    route: "/notifications",
  },
  {
    id: "view-leaderboard",
    label: "View leaderboard",
    description: "See the public daily and weekly leaderboard.",
    category: "Discover",
    phrases: ["view leaderboard", "leaderboard", "top players", "ranking"],
    keywords: ["rank", "players", "scores"],
    route: "/leaderboard",
  },
  {
    id: "verify-fairness",
    label: "Verify provable fairness",
    description: "Open the seed and round verifier.",
    category: "Discover",
    phrases: ["verify fairness", "provably fair", "fairness", "verify round", "seeds"],
    keywords: ["verify", "seeds", "hash", "proof"],
    route: "/fairness",
  },
  {
    id: "play-crash",
    label: "Play Crash",
    description: "Open the neon crash game.",
    category: "Play",
    phrases: ["play crash", "crash", "open crash"],
    keywords: ["plane", "multiplier", "game"],
    route: "/crash",
  },
  {
    id: "play-roulette",
    label: "Play Roulette",
    description: "Open the roulette table.",
    category: "Play",
    phrases: ["play roulette", "roulette", "open roulette", "wheel"],
    keywords: ["table", "game", "numbers"],
    route: "/roulette",
  },
  {
    id: "play-blackjack",
    label: "Play Blackjack",
    description: "Open the blackjack lounge.",
    category: "Play",
    phrases: ["play blackjack", "blackjack", "open blackjack", "21"],
    keywords: ["table", "cards", "dealer"],
    route: "/blackjack",
  },
  {
    id: "play-poker",
    label: "Play Poker",
    description: "Open the poker table.",
    category: "Play",
    phrases: ["play poker", "poker", "open poker", "holdem"],
    keywords: ["table", "cards", "hand"],
    route: "/poker",
  },
  {
    id: "play-slot",
    label: "Play Slots",
    description: "Open the slot machines.",
    category: "Play",
    phrases: ["play slots", "slots", "slot", "open slots", "reels"],
    keywords: ["reels", "machine", "game"],
    route: "/slot",
  },
  {
    id: "responsible-gaming",
    label: "Play responsibly",
    description: "Open limits, exclusions and responsible-play information.",
    category: "Account",
    phrases: ["play responsibly", "responsible gaming", "limits", "self exclusion"],
    keywords: ["safety", "limits", "exclusion", "help"],
    route: "/responsible-gaming",
  },
];

// Features from the feature registry that do not yet have a command.
// This keeps the command palette (global search) able to find every
// navigable feature without duplicating phrases by hand.
const CATEGORY_BY_GROUP: Record<string, CommandCategory> = {
  Overview: "Navigate",
  Games: "Play",
  Account: "Account",
  Trust: "Account",
  Info: "Discover",
  Auth: "Account",
};

const registryCommands: CommandDefinition[] = FEATURE_REGISTRY
  .filter((f) => !BASE_COMMANDS.some((c) => c.route === f.route))
  .map((f) => ({
    id: f.id,
    label: f.label,
    description: f.description,
    category: CATEGORY_BY_GROUP[f.category] ?? "Account",
    phrases: [f.label.toLowerCase(), ...f.keywords.slice(0, 4)],
    keywords: f.keywords,
    route: f.route,
  }));

export const COMMANDS: readonly CommandDefinition[] = [...BASE_COMMANDS, ...registryCommands];

const MAX_INPUT_LENGTH = 120;

/**
 * Strip control characters, collapse whitespace and cap length. The value is
 * only ever compared against the registry; it is never treated as code, a URL
 * or an HTML string.
 */
export function sanitizeCommandInput(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex -- intentional: strip control characters from user input
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_INPUT_LENGTH)
    .toLowerCase();
}

function score(command: CommandDefinition, query: string): number {
  if (!query) return 1;
  let best = 0;
  for (const phrase of command.phrases) {
    if (phrase === query) return 1000;
    if (phrase.startsWith(query)) best = Math.max(best, 800 - (phrase.length - query.length));
    else if (phrase.includes(query)) best = Math.max(best, 600 - (phrase.length - query.length));
  }
  if (command.label.toLowerCase().includes(query)) best = Math.max(best, 500);
  for (const keyword of command.keywords) {
    if (keyword === query) best = Math.max(best, 400);
    // Only accept a *prefix* of a keyword as a partial match. A substring test
    // in either direction lets unrelated sentences (e.g. "drop table users")
    // resolve to a game merely because they happen to contain "table".
    else if (query.length >= 2 && keyword.startsWith(query)) best = Math.max(best, 300);
  }
  // all words typed must appear somewhere in the command's searchable text
  const haystack = `${command.label} ${command.phrases.join(" ")} ${command.keywords.join(" ")}`.toLowerCase();
  const words = query.split(" ").filter(Boolean);
  const matched = words.filter((word) => haystack.includes(word)).length;
  if (matched === words.length) best = Math.max(best, 200 + matched);
  return best;
}

/** Resolve a typed command. Returns null rather than guessing when unsure. */
export function resolveCommand(raw: string): CommandDefinition | null {
  const query = sanitizeCommandInput(raw);
  if (!query) return null;
  let winner: CommandDefinition | null = null;
  let winnerScore = 0;
  for (const command of COMMANDS) {
    const s = score(command, query);
    if (s > winnerScore) {
      winner = command;
      winnerScore = s;
    }
  }
  return winnerScore >= 200 ? winner : null;
}

/** Autocomplete candidates, highest confidence first. */
export function suggestCommands(raw: string, limit = 7): CommandDefinition[] {
  const query = sanitizeCommandInput(raw);
  return COMMANDS
    .map((command) => ({ command, s: score(command, query) }))
    .filter(({ s }) => s > 0)
    .sort((a, b) => b.s - a.s || a.command.label.localeCompare(b.command.label))
    .slice(0, Math.max(1, Math.min(limit, 12)))
    .map(({ command }) => command);
}

/** A route is navigable only if a registered command owns it. */
export function isRegisteredRoute(route: string): boolean {
  return COMMANDS.some((command) => command.route === route);
}

export function commandById(id: string): CommandDefinition | null {
  return COMMANDS.find((command) => command.id === id) ?? null;
}
