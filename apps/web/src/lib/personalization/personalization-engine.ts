/* ---------- PHASE 57: local-only personalization preview ---------- */

import { useEffect, useState } from "react";

/* ---------- Types ---------- */
export interface UserPreferences {
  // Interface preferences
  themeIntensity: "low" | "medium" | "high";
  backgroundAtmosphere: "minimal" | "standard" | "immersive";
  animationIntensity: "reduced" | "standard" | "full";
  dashboardDensity: "compact" | "standard" | "spacious";
  accentColor: "cyan" | "purple" | "pink" | "gold";

  // Content preferences
  favoriteGames: string[];
  favoriteCategories: string[];
  recentlyPlayed: string[];
  recentlyVisited: string[];

  // Notification preferences
  notificationTypes: string[];
  notificationFrequency: "realtime" | "hourly" | "daily";

  // Accessibility
  reducedMotion: boolean;
  highContrast: boolean;
  fontSize: "small" | "medium" | "large";

  // Discovery
  discoveryPreferences: string[];
  showRecommendations: boolean;

  // Personalization toggle
  personalizationEnabled: boolean;
}

export interface Recommendation {
  gameId: string;
  gameName: string;
  reason: string;
  score: number;
  category: string;
}

export interface DashboardWidget {
  id: string;
  type: "balance" | "recent-games" | "favorites" | "achievements" | "tournaments" | "notifications" | "quick-actions" | "stats";
  title: string;
  visible: boolean;
  order: number;
  size: "small" | "medium" | "large";
}

const THEME_INTENSITIES = ["low", "medium", "high"] as const;
const ATMOSPHERES = ["minimal", "standard", "immersive"] as const;
const ANIMATION_LEVELS = ["reduced", "standard", "full"] as const;
const DASHBOARD_DENSITIES = ["compact", "standard", "spacious"] as const;
const ACCENTS = ["cyan", "purple", "pink", "gold"] as const;
const NOTIFICATION_TYPES = ["game", "tournament", "social", "security"] as const;
const NOTIFICATION_FREQUENCIES = ["realtime", "hourly", "daily"] as const;
const FONT_SIZES = ["small", "medium", "large"] as const;
const WIDGET_SIZES = ["small", "medium", "large"] as const;

const DEFAULT_PREFERENCES: UserPreferences = {
  themeIntensity: "medium",
  backgroundAtmosphere: "standard",
  animationIntensity: "standard",
  dashboardDensity: "standard",
  accentColor: "cyan",
  favoriteGames: [],
  favoriteCategories: [],
  recentlyPlayed: [],
  recentlyVisited: [],
  notificationTypes: [...NOTIFICATION_TYPES],
  notificationFrequency: "realtime",
  reducedMotion: false,
  highContrast: false,
  fontSize: "medium",
  discoveryPreferences: [],
  showRecommendations: true,
  personalizationEnabled: true,
};

const DEFAULT_WIDGETS: DashboardWidget[] = [
  { id: "balance", type: "balance", title: "Balance", visible: true, order: 0, size: "medium" },
  { id: "recent-games", type: "recent-games", title: "Recent Games", visible: true, order: 1, size: "medium" },
  { id: "favorites", type: "favorites", title: "Favorites", visible: true, order: 2, size: "medium" },
  { id: "achievements", type: "achievements", title: "Achievements", visible: true, order: 3, size: "small" },
  { id: "tournaments", type: "tournaments", title: "Tournaments", visible: true, order: 4, size: "small" },
  { id: "notifications", type: "notifications", title: "Notifications", visible: true, order: 5, size: "small" },
  { id: "quick-actions", type: "quick-actions", title: "Quick Actions", visible: true, order: 6, size: "small" },
  { id: "stats", type: "stats", title: "Stats", visible: true, order: 7, size: "medium" },
];

/** Deliberately not `gp.preferences`: this preview never claims to be synced. */
const STORAGE_KEY = "gp:personalization";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? value as T
    : fallback;
}

function stringArray(value: unknown, fallback: readonly string[], limit: number): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .slice(0, limit);
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Stored JSON is untrusted input even in a local-only preview. Corrupt or
 * hand-edited values are normalised instead of being spread over the defaults
 * and crashing the screen on `favoriteGames.length`.
 */
function normalizePreferences(raw: unknown): UserPreferences {
  const p = asRecord(raw);
  return {
    themeIntensity: oneOf(p.themeIntensity, THEME_INTENSITIES, DEFAULT_PREFERENCES.themeIntensity),
    backgroundAtmosphere: oneOf(p.backgroundAtmosphere, ATMOSPHERES, DEFAULT_PREFERENCES.backgroundAtmosphere),
    animationIntensity: oneOf(p.animationIntensity, ANIMATION_LEVELS, DEFAULT_PREFERENCES.animationIntensity),
    dashboardDensity: oneOf(p.dashboardDensity, DASHBOARD_DENSITIES, DEFAULT_PREFERENCES.dashboardDensity),
    accentColor: oneOf(p.accentColor, ACCENTS, DEFAULT_PREFERENCES.accentColor),
    favoriteGames: stringArray(p.favoriteGames, [], 100),
    favoriteCategories: stringArray(p.favoriteCategories, [], 50),
    recentlyPlayed: stringArray(p.recentlyPlayed, [], 10),
    recentlyVisited: stringArray(p.recentlyVisited, [], 20),
    notificationTypes: stringArray(p.notificationTypes, NOTIFICATION_TYPES, NOTIFICATION_TYPES.length),
    notificationFrequency: oneOf(p.notificationFrequency, NOTIFICATION_FREQUENCIES, DEFAULT_PREFERENCES.notificationFrequency),
    reducedMotion: booleanOr(p.reducedMotion, DEFAULT_PREFERENCES.reducedMotion),
    highContrast: booleanOr(p.highContrast, DEFAULT_PREFERENCES.highContrast),
    fontSize: oneOf(p.fontSize, FONT_SIZES, DEFAULT_PREFERENCES.fontSize),
    discoveryPreferences: stringArray(p.discoveryPreferences, [], 50),
    showRecommendations: booleanOr(p.showRecommendations, DEFAULT_PREFERENCES.showRecommendations),
    personalizationEnabled: booleanOr(p.personalizationEnabled, DEFAULT_PREFERENCES.personalizationEnabled),
  };
}

function normalizeWidgets(raw: unknown): DashboardWidget[] {
  if (!Array.isArray(raw)) return DEFAULT_WIDGETS.map((w) => ({ ...w }));

  const seen = new Set<string>();
  const widgets: DashboardWidget[] = [];
  for (const candidate of raw.slice(0, DEFAULT_WIDGETS.length)) {
    const w = asRecord(candidate);
    const id = typeof w.id === "string" ? w.id : "";
    const base = DEFAULT_WIDGETS.find((widget) => widget.id === id);
    if (!base || seen.has(id)) continue;
    seen.add(id);
    widgets.push({
      ...base,
      visible: booleanOr(w.visible, base.visible),
      order: typeof w.order === "number" && Number.isFinite(w.order) ? w.order : base.order,
      size: oneOf(w.size, WIDGET_SIZES, base.size),
    });
  }
  for (const base of DEFAULT_WIDGETS) {
    if (!seen.has(base.id)) widgets.push({ ...base });
  }
  return widgets.sort((a, b) => a.order - b.order);
}

/* ---------- Personalization Engine ---------- */
class PersonalizationEngine {
  private preferences: UserPreferences;
  private widgets: DashboardWidget[];
  private listeners: Set<() => void> = new Set();

  constructor() {
    this.preferences = this.loadPreferences();
    this.widgets = this.loadWidgets();
  }

  private loadPreferences(): UserPreferences {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return normalizePreferences(JSON.parse(saved) as unknown);
    } catch {
      // Storage can be unavailable or corrupt; fall through to documented defaults.
    }
    return { ...DEFAULT_PREFERENCES, notificationTypes: [...NOTIFICATION_TYPES] };
  }

  private loadWidgets(): DashboardWidget[] {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return normalizeWidgets(asRecord(JSON.parse(saved) as unknown).widgets);
    } catch {
      // Storage can be unavailable or corrupt; fall through to documented defaults.
    }
    return DEFAULT_WIDGETS.map((w) => ({ ...w }));
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        preferences: this.preferences,
        widgets: this.widgets,
      }));
    } catch {
      // Persistence is best effort; in-memory state still updates.
    }
    this.notifyListeners();
  }

  private notifyListeners(): void {
    this.listeners.forEach((l) => l());
  }

  /* ---------- Preferences ---------- */
  getPreferences(): UserPreferences {
    return { ...this.preferences, notificationTypes: [...this.preferences.notificationTypes] };
  }

  updatePreference<K extends keyof UserPreferences>(key: K, value: UserPreferences[K]): void {
    this.preferences[key] = value;
    this.save();
  }

  updatePreferences(updates: Partial<UserPreferences>): void {
    this.preferences = { ...this.preferences, ...updates };
    this.save();
  }

  resetPreferences(): void {
    this.preferences = { ...DEFAULT_PREFERENCES, notificationTypes: [...NOTIFICATION_TYPES] };
    this.widgets = DEFAULT_WIDGETS.map((w) => ({ ...w }));
    this.save();
  }

  /* ---------- Favorite Games ---------- */
  addFavorite(gameId: string): void {
    if (!this.preferences.favoriteGames.includes(gameId)) {
      this.preferences.favoriteGames.push(gameId);
      this.save();
    }
  }

  removeFavorite(gameId: string): void {
    this.preferences.favoriteGames = this.preferences.favoriteGames.filter((g) => g !== gameId);
    this.save();
  }

  isFavorite(gameId: string): boolean {
    return this.preferences.favoriteGames.includes(gameId);
  }

  /* ---------- Recently Played ---------- */
  addRecentlyPlayed(gameId: string): void {
    this.preferences.recentlyPlayed = [gameId, ...this.preferences.recentlyPlayed.filter((g) => g !== gameId)].slice(0, 10);
    this.save();
  }

  /* ---------- Recently Visited ---------- */
  addRecentlyVisited(path: string): void {
    this.preferences.recentlyVisited = [path, ...this.preferences.recentlyVisited.filter((p) => p !== path)].slice(0, 20);
    this.save();
  }

  /* ---------- Dashboard Widgets ---------- */
  getWidgets(): DashboardWidget[] {
    return [...this.widgets].sort((a, b) => a.order - b.order);
  }

  toggleWidget(id: string): void {
    const widget = this.widgets.find((w) => w.id === id);
    if (widget) {
      widget.visible = !widget.visible;
      this.save();
    }
  }

  reorderWidgets(fromIndex: number, toIndex: number): void {
    const sorted = [...this.widgets].sort((a, b) => a.order - b.order);
    const [moved] = sorted.splice(fromIndex, 1) as [DashboardWidget];
    sorted.splice(toIndex, 0, moved);
    sorted.forEach((w, i) => (w.order = i));
    this.widgets = sorted;
    this.save();
  }

  resetWidgets(): void {
    this.widgets = DEFAULT_WIDGETS.map((w) => ({ ...w }));
    this.save();
  }

  /* ---------- Recommendations ---------- */
  getRecommendations(availableGames: { code: string; name: string; category: string }[]): Recommendation[] {
    if (!this.preferences.personalizationEnabled || !this.preferences.showRecommendations) {
      return [];
    }

    const recommendations: Recommendation[] = [];
    const favorites = this.preferences.favoriteGames;
    const recent = this.preferences.recentlyPlayed;
    const favCategories = this.preferences.favoriteCategories;

    // Deterministic rules only: no inferred traits, outcomes or "intensity".
    availableGames.forEach((game) => {
      if (favorites.includes(game.code)) return;
      if (recent.includes(game.code)) return;

      let score = 0;
      let reason = "";

      const favGame = availableGames.find((g) => favorites.includes(g.code) && g.category === game.category);
      if (favGame) {
        score += 30;
        reason = `Because you favor ${favGame.name}`;
      }

      if (favCategories.includes(game.category)) {
        score += 20;
        if (!reason) reason = `Matches your preferred category: ${game.category}`;
      }

      const recentSimilar = availableGames.find((g) => recent.includes(g.code) && g.category === game.category);
      if (recentSimilar) {
        score += 15;
        if (!reason) reason = `Similar to ${recentSimilar.name} you played recently`;
      }

      if (score > 0) {
        recommendations.push({
          gameId: game.code,
          gameName: game.name,
          reason,
          score,
          category: game.category,
        });
      }
    });

    return recommendations.sort((a, b) => b.score - a.score).slice(0, 6);
  }

  /* ---------- Subscribe ---------- */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

let engineInstance: PersonalizationEngine | null = null;

export function getPersonalizationEngine(): PersonalizationEngine {
  if (!engineInstance) {
    engineInstance = new PersonalizationEngine();
  }
  return engineInstance;
}

export function usePersonalization() {
  const engine = getPersonalizationEngine();
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    const unsubscribe = engine.subscribe(() => forceUpdate((n) => n + 1));
    return unsubscribe;
  }, [engine]);

  return {
    preferences: engine.getPreferences(),
    widgets: engine.getWidgets(),
    updatePreference: <K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) => engine.updatePreference(key, value),
    updatePreferences: (updates: Partial<UserPreferences>) => engine.updatePreferences(updates),
    resetPreferences: () => engine.resetPreferences(),
    addFavorite: (id: string) => engine.addFavorite(id),
    removeFavorite: (id: string) => engine.removeFavorite(id),
    isFavorite: (id: string) => engine.isFavorite(id),
    addRecentlyPlayed: (id: string) => engine.addRecentlyPlayed(id),
    addRecentlyVisited: (path: string) => engine.addRecentlyVisited(path),
    toggleWidget: (id: string) => engine.toggleWidget(id),
    reorderWidgets: (from: number, to: number) => engine.reorderWidgets(from, to),
    resetWidgets: () => engine.resetWidgets(),
    getRecommendations: (games: { code: string; name: string; category: string }[]) => engine.getRecommendations(games),
  };
}

export default {
  getPersonalizationEngine,
  usePersonalization,
  DEFAULT_PREFERENCES,
  DEFAULT_WIDGETS,
};
