import type { MotionPreset } from "@gp/ui";

/**
 * Page-level environments. The router asks this module what "world" it is in;
 * the transition engine then applies one accent, one entrance preset and one
 * loading skeleton per destination. Nothing here changes application state or
 * gameplay — it only describes presentation.
 */
export type EnvironmentId =
  | "dashboard"
  | "game"
  | "vip"
  | "tournament"
  | "nexus"
  | "social"
  | "studio"
  | "wallet"
  | "auth"
  | "public";

export type SkeletonKind =
  | "dashboard"
  | "game"
  | "leaderboard"
  | "profile"
  | "wallet"
  | "tournament"
  | "social"
  | "generic";

export interface EnvironmentDefinition {
  id: EnvironmentId;
  label: string;
  description: string;
  accent: string;
  preset: MotionPreset;
}

const ENVIRONMENTS: Record<EnvironmentId, EnvironmentDefinition> = {
  dashboard: {
    id: "dashboard",
    label: "Command deck",
    description: "Neo-2077 city interface",
    accent: "var(--primary)",
    preset: "standard",
  },
  game: {
    id: "game",
    label: "Game bay",
    description: "Dedicated gameplay environment",
    accent: "var(--accent)",
    preset: "game",
  },
  vip: {
    id: "vip",
    label: "VIP lounge",
    description: "Luxury cinematic atmosphere",
    accent: "var(--warning)",
    preset: "vip",
  },
  tournament: {
    id: "tournament",
    label: "Tournament arena",
    description: "Championship reveal",
    accent: "var(--accent-2)",
    preset: "tournament",
  },
  nexus: {
    id: "nexus",
    label: "NEXUS command",
    description: "Neural command interface",
    accent: "var(--info)",
    preset: "nexus",
  },
  social: {
    id: "social",
    label: "Community hub",
    description: "Connected digital community",
    accent: "var(--success)",
    preset: "standard",
  },
  studio: {
    id: "studio",
    label: "Personalization studio",
    description: "Configuration environment",
    accent: "var(--accent)",
    preset: "standard",
  },
  wallet: {
    id: "wallet",
    label: "Vault",
    description: "Wallet and transaction environment",
    accent: "var(--warning)",
    preset: "standard",
  },
  auth: {
    id: "auth",
    label: "Access terminal",
    description: "Authentication environment",
    accent: "var(--info)",
    preset: "auth",
  },
  public: {
    id: "public",
    label: "Public terminal",
    description: "Pre-entry information environment",
    accent: "var(--primary)",
    preset: "standard",
  },
};

interface RouteRule {
  match: (path: string) => boolean;
  environment: EnvironmentId;
  skeleton: SkeletonKind;
}

/** More specific rules must come first. */
const RULES: RouteRule[] = [
  { match: (p) => p === "/login" || p === "/register" || p === "/forgot", environment: "auth", skeleton: "generic" },
  { match: (p) => p === "/vip" || p.startsWith("/vip/"), environment: "vip", skeleton: "profile" },
  { match: (p) => p.startsWith("/tournament"), environment: "tournament", skeleton: "tournament" },
  { match: (p) => p.startsWith("/nexus"), environment: "nexus", skeleton: "social" },
  { match: (p) => p === "/wallet" || p.startsWith("/wallet/") || p.startsWith("/payments/"), environment: "wallet", skeleton: "wallet" },
  { match: (p) => p === "/leaderboard" || p === "/referral" || p === "/notifications" || p === "/support", environment: "social", skeleton: "leaderboard" },
  { match: (p) => p === "/profile" || p === "/settings" || p === "/progression", environment: "studio", skeleton: "profile" },
  {
    match: (p) =>
      p === "/crash" ||
      p === "/roulette" ||
      p === "/blackjack" ||
      p === "/poker" ||
      p === "/slot" ||
      p.startsWith("/games/"),
    environment: "game",
    skeleton: "game",
  },
  { match: (p) => p === "/" || p === "", environment: "dashboard", skeleton: "dashboard" },
];

function ruleFor(pathname: string): RouteRule {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return RULES.find((rule) => rule.match(normalized)) ?? {
    match: () => true,
    environment: "public",
    skeleton: "generic",
  };
}

export function environmentForPath(pathname: string): EnvironmentDefinition {
  return ENVIRONMENTS[ruleFor(pathname).environment];
}

export function skeletonForPath(pathname: string): SkeletonKind {
  return ruleFor(pathname).skeleton;
}

export function routeLabel(pathname: string): string {
  return environmentForPath(pathname).label;
}

/**
 * Human, destination-specific titles. Environment labels describe the visual
 * "world" (Vault, Access terminal, …) and are deliberately not page names.
 * These titles drive both `document.title` and screen-reader announcements.
 */
const ROUTE_TITLES: Record<string, string> = {
  "/": "Home",
  "/login": "Sign in",
  "/register": "Create account",
  "/forgot": "Reset password",
  "/vip": "VIP lounge",
  "/wallet": "Wallet",
  "/wallet/deposit/crypto": "Crypto deposit",
  "/wallet/deposit/fiat": "Fiat deposit",
  "/wallet/withdraw": "Withdraw",
  "/leaderboard": "Leaderboard",
  "/referral": "Referral",
  "/notifications": "Notifications",
  "/support": "Help & support",
  "/profile": "Profile",
  "/settings": "Settings",
  "/progression": "Progression",
  "/crash": "Crash",
  "/roulette": "Roulette",
  "/blackjack": "Blackjack",
  "/poker": "Poker",
  "/slot": "Slot",
  "/history": "History",
  "/fairness": "Fairness",
  "/responsible-gaming": "Responsible gaming",
  "/legal/terms": "Terms of service",
  "/legal/privacy": "Privacy policy",
  "/legal/disclaimer": "Legal disclaimer",
  "/legal/intellectual-property": "Intellectual property",
  "/legal/age-verification": "Age verification",
};

const GAME_TITLES: Record<string, string> = {
  crash: "Crash",
  roulette: "Roulette",
  blackjack: "Blackjack",
  poker: "Poker",
  slot: "Slot",
};

function humanizeSegment(segment: string): string {
  return segment.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function isIdentifierSegment(segment: string): boolean {
  return (
    /^\d+$/.test(segment) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) ||
    /^(?=.*\d)[a-z0-9_-]{4,}$/i.test(segment)
  );
}

/** Prefer a named route over the generic environment label. */
export function pageLabel(pathname: string): string {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  const exact = ROUTE_TITLES[normalized];
  if (exact) return exact;

  const segments = normalized.split("/").filter(Boolean);
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last) return environmentForPath(normalized).label;

  if (first === "games") return GAME_TITLES[last] ?? humanizeSegment(last);

  if (isIdentifierSegment(last)) {
    const namedParent = ROUTE_TITLES[`/${first}`];
    if (namedParent) return namedParent;
    const parent = segments.at(-2);
    return parent ? humanizeSegment(parent) : environmentForPath(normalized).label;
  }

  return humanizeSegment(last);
}
