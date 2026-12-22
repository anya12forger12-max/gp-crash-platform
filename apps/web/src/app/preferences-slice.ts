import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

/**
 * Player-owned preferences for the command center.
 *
 * Everything here is local to the player and is persisted through the existing
 * native storage bridge (Capacitor Preferences on the APK, localStorage in a
 * browser). It deliberately holds no financial data and no invented profile
 * fields -- only choices the player actually made in this UI.
 */

export const NOTIFICATION_CATEGORIES = ["bets", "wallet", "vip", "safety", "system"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Single source of truth for game categories (mirrored by game-catalog.ts). */
export const DISCOVERY_CATEGORIES = ["Crash", "Table", "Slots", "Classic", "Other"] as const;
export type DiscoveryCategory = (typeof DISCOVERY_CATEGORIES)[number];

export interface PreferencesState {
  /** Game codes the player starred in discovery / the command center. */
  favorites: string[];
  /** Notification categories the player chose to hide. Never a fake alert filter. */
  mutedCategories: NotificationCategory[];
  /** Command ids the player actually ran, newest first (bounded). */
  recentCommands: string[];
  /** Categories the player explicitly selected in Discovery preferences. */
  favoriteCategories: DiscoveryCategory[];
  /** Whether the player wants the transparent "not played yet" suggestions. */
  showRecommendations: boolean;
}

const MAX_FAVORITES = 50;
const MAX_RECENT_COMMANDS = 8;

const initialState: PreferencesState = {
  favorites: [],
  mutedCategories: [],
  recentCommands: [],
  favoriteCategories: [],
  showRecommendations: true,
};

/** Only known game codes may be persisted. A crafted storage value is discarded. */
function cleanCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value.filter((v): v is string => typeof v === "string" && /^[a-z0-9_-]{1,32}$/.test(v)),
  )].slice(0, MAX_FAVORITES);
}

function cleanCategories(value: unknown): NotificationCategory[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value.filter((v): v is NotificationCategory =>
      typeof v === "string" && (NOTIFICATION_CATEGORIES as readonly string[]).includes(v),
    ),
  )];
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value.filter((v): v is string => typeof v === "string" && /^[a-z0-9-]{1,48}$/.test(v)),
  )].slice(0, MAX_RECENT_COMMANDS);
}

function cleanDiscoveryCategories(value: unknown): DiscoveryCategory[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value.filter((v): v is DiscoveryCategory =>
      typeof v === "string" && (DISCOVERY_CATEGORIES as readonly string[]).includes(v),
    ),
  )];
}

/** Hydration from persisted storage, validated before it reaches the store. */
export function parseStoredPreferences(raw: string | null): PreferencesState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PreferencesState>;
    return {
      favorites: cleanCodes(parsed.favorites),
      mutedCategories: cleanCategories(parsed.mutedCategories),
      recentCommands: cleanIds(parsed.recentCommands),
      favoriteCategories: cleanDiscoveryCategories(parsed.favoriteCategories),
      // A missing/invalid value means "on", matching the spec's default.
      showRecommendations: typeof parsed.showRecommendations === "boolean" ? parsed.showRecommendations : true,
    };
  } catch {
    return null;
  }
}

const slice = createSlice({
  name: "preferences",
  initialState,
  reducers: {
    preferencesHydrated(state, action: PayloadAction<PreferencesState>) {
      state.favorites = cleanCodes(action.payload.favorites);
      state.mutedCategories = cleanCategories(action.payload.mutedCategories);
      state.recentCommands = cleanIds(action.payload.recentCommands);
      state.favoriteCategories = cleanDiscoveryCategories(action.payload.favoriteCategories);
      state.showRecommendations = typeof action.payload.showRecommendations === "boolean"
        ? action.payload.showRecommendations
        : true;
    },
    favoriteToggled(state, action: PayloadAction<string>) {
      const code = action.payload.trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(code)) return;
      const index = state.favorites.indexOf(code);
      if (index >= 0) state.favorites.splice(index, 1);
      else state.favorites = [code, ...state.favorites].slice(0, MAX_FAVORITES);
    },
    categoryMuteToggled(state, action: PayloadAction<NotificationCategory>) {
      const category = action.payload;
      if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) return;
      const index = state.mutedCategories.indexOf(category);
      if (index >= 0) state.mutedCategories.splice(index, 1);
      else state.mutedCategories.push(category);
    },
    commandUsed(state, action: PayloadAction<string>) {
      const id = action.payload;
      if (!/^[a-z0-9-]{1,48}$/.test(id)) return;
      state.recentCommands = [id, ...state.recentCommands.filter((x) => x !== id)].slice(0, MAX_RECENT_COMMANDS);
    },
    /** Explicit category interests; no behaviour is inferred from play history. */
    favoriteCategoryToggled(state, action: PayloadAction<DiscoveryCategory>) {
      const category = action.payload;
      if (!(DISCOVERY_CATEGORIES as readonly string[]).includes(category)) return;
      const index = state.favoriteCategories.indexOf(category);
      if (index >= 0) state.favoriteCategories.splice(index, 1);
      else state.favoriteCategories.push(category);
    },
    recommendationsToggled(state, action: PayloadAction<boolean>) {
      state.showRecommendations = action.payload === true;
    },
    preferencesReset(state) {
      state.favorites = [];
      state.mutedCategories = [];
      state.recentCommands = [];
      state.favoriteCategories = [];
      state.showRecommendations = true;
    },
  },
});

export const {
  preferencesHydrated,
  favoriteToggled,
  categoryMuteToggled,
  commandUsed,
  favoriteCategoryToggled,
  recommendationsToggled,
  preferencesReset,
} = slice.actions;

export const preferencesReducer = slice.reducer;
