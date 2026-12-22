/**
 * NEO-2077 environment identities.
 *
 * This module is deliberately pure: it maps a route to a scene identity and
 * nothing else. It has no React, no DOM and no artwork imports so the mapping
 * can be tested and reused (the admin app mirrors the same vocabulary).
 *
 * Artwork keys refer to the existing, locally owned WebP scenes in
 * `components/visual-system.tsx`; no new art or invented data is introduced.
 */
export type SceneId =
  | "skyline"
  | "command"
  | "district"
  | "lounge"
  | "cardroom"
  | "arena"
  | "arcade"
  | "launch"
  | "penthouse"
  | "tournament"
  | "social"
  | "service"
  | "quiet";

export type SceneArtKey = "hero" | "casino" | "vip" | "crash" | "roulette" | "blackjack" | "poker" | "slot";

export type ParticleStyle = "city" | "data" | "dust" | "cards" | "sparks" | "none";

export interface SceneIdentity {
  id: SceneId;
  /** Human-readable label used in QA and the environment debug attribute. */
  label: string;
  artKey: SceneArtKey;
  /** Semantic token names, never literal colours — themes keep working. */
  accent: "--cyan" | "--blue" | "--purple" | "--pink" | "--gold";
  secondary: "--cyan" | "--blue" | "--purple" | "--pink" | "--gold";
  artOpacity: number;
  fogOpacity: number;
  gridOpacity: number;
  particleOpacity: number;
  particle: ParticleStyle;
  /** Parallax distance in px; 0 disables pointer/scroll motion entirely. */
  parallax: number;
  /** Animation duration for the slow lighting layers. */
  speedSeconds: number;
}

export const SCENES: Record<SceneId, SceneIdentity> = {
  skyline: {
    id: "skyline",
    label: "City skyline",
    artKey: "hero",
    accent: "--cyan",
    secondary: "--pink",
    artOpacity: 0.3,
    fogOpacity: 0.5,
    gridOpacity: 0.12,
    particleOpacity: 0.55,
    particle: "city",
    parallax: 18,
    speedSeconds: 24,
  },
  command: {
    id: "command",
    label: "Command center",
    artKey: "casino",
    accent: "--cyan",
    secondary: "--blue",
    artOpacity: 0.15,
    fogOpacity: 0.32,
    gridOpacity: 0.32,
    particleOpacity: 0.38,
    particle: "data",
    parallax: 8,
    speedSeconds: 30,
  },
  district: {
    id: "district",
    label: "Lobby district",
    artKey: "casino",
    accent: "--gold",
    secondary: "--cyan",
    artOpacity: 0.24,
    fogOpacity: 0.42,
    gridOpacity: 0.12,
    particleOpacity: 0.34,
    particle: "dust",
    parallax: 14,
    speedSeconds: 28,
  },
  lounge: {
    id: "lounge",
    label: "Poker lounge",
    artKey: "poker",
    accent: "--gold",
    secondary: "--purple",
    artOpacity: 0.26,
    fogOpacity: 0.45,
    gridOpacity: 0.07,
    particleOpacity: 0.3,
    particle: "dust",
    parallax: 12,
    speedSeconds: 34,
  },
  cardroom: {
    id: "cardroom",
    label: "Blackjack card room",
    artKey: "blackjack",
    accent: "--cyan",
    secondary: "--gold",
    artOpacity: 0.24,
    fogOpacity: 0.38,
    gridOpacity: 0.08,
    particleOpacity: 0.3,
    particle: "cards",
    parallax: 10,
    speedSeconds: 32,
  },
  arena: {
    id: "arena",
    label: "Roulette arena",
    artKey: "roulette",
    accent: "--purple",
    secondary: "--pink",
    artOpacity: 0.27,
    fogOpacity: 0.44,
    gridOpacity: 0.1,
    particleOpacity: 0.44,
    particle: "sparks",
    parallax: 16,
    speedSeconds: 22,
  },
  arcade: {
    id: "arcade",
    label: "Slots arcade",
    artKey: "slot",
    accent: "--pink",
    secondary: "--cyan",
    artOpacity: 0.27,
    fogOpacity: 0.42,
    gridOpacity: 0.14,
    particleOpacity: 0.42,
    particle: "sparks",
    parallax: 14,
    speedSeconds: 20,
  },
  launch: {
    id: "launch",
    label: "Crash launch pad",
    artKey: "crash",
    accent: "--pink",
    secondary: "--purple",
    artOpacity: 0.22,
    fogOpacity: 0.4,
    gridOpacity: 0.16,
    particleOpacity: 0.5,
    particle: "sparks",
    parallax: 20,
    speedSeconds: 18,
  },
  penthouse: {
    id: "penthouse",
    label: "VIP penthouse",
    artKey: "vip",
    accent: "--gold",
    secondary: "--purple",
    artOpacity: 0.3,
    fogOpacity: 0.48,
    gridOpacity: 0.06,
    particleOpacity: 0.32,
    particle: "dust",
    parallax: 12,
    speedSeconds: 36,
  },
  tournament: {
    id: "tournament",
    label: "Tournament arena",
    artKey: "vip",
    accent: "--gold",
    secondary: "--cyan",
    artOpacity: 0.24,
    fogOpacity: 0.4,
    gridOpacity: 0.1,
    particleOpacity: 0.46,
    particle: "sparks",
    parallax: 14,
    speedSeconds: 26,
  },
  social: {
    id: "social",
    label: "Social district",
    artKey: "casino",
    accent: "--cyan",
    secondary: "--purple",
    artOpacity: 0.18,
    fogOpacity: 0.34,
    gridOpacity: 0.1,
    particleOpacity: 0.28,
    particle: "dust",
    parallax: 10,
    speedSeconds: 30,
  },
  service: {
    id: "service",
    label: "Service concourse",
    artKey: "casino",
    accent: "--blue",
    secondary: "--cyan",
    artOpacity: 0.11,
    fogOpacity: 0.26,
    gridOpacity: 0.09,
    particleOpacity: 0.18,
    particle: "data",
    parallax: 6,
    speedSeconds: 38,
  },
  quiet: {
    id: "quiet",
    label: "Quiet threshold",
    artKey: "hero",
    accent: "--cyan",
    secondary: "--blue",
    artOpacity: 0.08,
    fogOpacity: 0.22,
    gridOpacity: 0.05,
    particleOpacity: 0.12,
    particle: "none",
    parallax: 0,
    speedSeconds: 40,
  },
};

const PREFIX_MATCHES: ReadonlyArray<readonly [string, SceneId]> = [
  ["/crash", "launch"],
  ["/roulette", "arena"],
  ["/blackjack", "cardroom"],
  ["/poker", "lounge"],
  ["/slot", "arcade"],
  ["/games/roulette", "arena"],
  ["/games/blackjack", "cardroom"],
  ["/games/poker", "lounge"],
  ["/games/slot", "arcade"],
  ["/command", "command"],
  ["/leaderboard", "tournament"],
  ["/tournaments", "tournament"],
  ["/vip", "penthouse"],
  ["/rewards", "penthouse"],
  ["/promotions", "penthouse"],
  ["/discover", "district"],
  ["/favorites", "district"],
  ["/personalization", "district"],
  ["/social", "social"],
  ["/referral", "social"],
  ["/notifications", "social"],
  ["/wallet", "service"],
  ["/history", "service"],
  ["/payments", "service"],
  ["/profile", "service"],
  ["/settings", "service"],
  ["/fairness", "service"],
  ["/responsible-gaming", "service"],
  ["/support", "service"],
  ["/legal", "quiet"],
  ["/login", "quiet"],
  ["/register", "quiet"],
  ["/forgot", "quiet"],
];

/** Longest-prefix wins, so `/games/roulette` is not captured by a shorter rule. */
export function sceneForPath(path: string): SceneIdentity {
  const normalized = path.split("?")[0]?.split("#")[0] || "/";
  const matches = PREFIX_MATCHES.filter(([prefix]) => normalized === prefix || normalized.startsWith(`${prefix}/`));
  matches.sort((a, b) => b[0].length - a[0].length);
  const id: SceneId = matches[0]?.[1] ?? (normalized === "/" ? "skyline" : "service");
  return SCENES[id];
}

/** Game cards pick up their room's accent without owning a second palette. */
export function sceneForGame(code: string): SceneIdentity {
  const normalized = code.toLowerCase().replace(/s$/, "");
  const map: Record<string, SceneId> = {
    crash: "launch",
    roulette: "arena",
    blackjack: "cardroom",
    poker: "lounge",
    slot: "arcade",
  };
  return SCENES[map[normalized] ?? "district"];
}
