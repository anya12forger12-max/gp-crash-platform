import { z } from "zod";

/**
 * Wire schemas for personalization.
 *
 * The strictness is a security boundary: an unknown field is rejected rather
 * than persisted. That is what stops a caller from smuggling a password, an
 * OTP, a recovery code or payment credentials into a preferences row through
 * an innocuous-looking PATCH body.
 */

export const THEME_INTENSITIES = ["subtle", "standard", "immersive"] as const;
export const ANIMATION_INTENSITIES = ["system", "reduced", "full"] as const;
export const DENSITIES = ["compact", "standard", "spacious"] as const;
export const ACCENTS = ["cyan", "purple", "pink", "gold"] as const;
export const THEMES = ["dark", "light", "system"] as const;
export const LANGUAGES = ["en", "hi", "te"] as const;
export const DISCOVERY_CATEGORIES = ["Crash", "Table", "Slots", "Classic", "Other"] as const;
export const NOTIFICATION_CATEGORIES = ["bets", "wallet", "vip", "safety", "system"] as const;
export const DASHBOARD_WIDGETS = [
  "balance", "recent-games", "favorites", "achievements", "tournaments", "notifications", "quick-actions",
] as const;

export const GAME_CODE = z.string().trim().regex(/^[a-z0-9_-]{1,32}$/);
export const SHORT_TOKEN = z.string().trim().regex(/^[a-z0-9_-]{1,48}$/);

export const widgetLayoutSchema = z.object({
  id: z.enum(DASHBOARD_WIDGETS),
  visible: z.boolean(),
  order: z.number().int().min(0).max(64),
}).strict();

/**
 * Every field is optional and bounded. No free-form object is accepted: an
 * accessibility object, for example, has exactly three named booleans/enums.
 */
export const preferencesPatchSchema = z.object({
  theme: z.enum(THEMES).optional(),
  language: z.enum(LANGUAGES).optional(),
  region: z.string().trim().regex(/^[A-Z]{2}(-[A-Z0-9]{2,4})?$/).optional(),
  themeIntensity: z.enum(THEME_INTENSITIES).optional(),
  animationIntensity: z.enum(ANIMATION_INTENSITIES).optional(),
  dashboardDensity: z.enum(DENSITIES).optional(),
  accent: z.enum(ACCENTS).optional(),
  favoriteGames: z.array(GAME_CODE).max(50).optional(),
  favoriteCategories: z.array(z.enum(DISCOVERY_CATEGORIES)).max(5).optional(),
  mutedCategories: z.array(z.enum(NOTIFICATION_CATEGORIES)).max(5).optional(),
  notificationTypes: z.array(z.enum(NOTIFICATION_CATEGORIES)).max(5).optional(),
  accessibility: z.object({
    reducedMotion: z.boolean().optional(),
    highContrast: z.boolean().optional(),
    fontSize: z.enum(["small", "medium", "large"]).optional(),
  }).strict().optional(),
  personalizationEnabled: z.boolean().optional(),
  recommendationsEnabled: z.boolean().optional(),
  dashboardLayout: z.array(widgetLayoutSchema).max(16).optional(),
}).strict();

export type PreferencesPatch = z.output<typeof preferencesPatchSchema>;

/**
 * Minimal, allowlisted activity events.
 *
 * Search terms are deliberately NOT transmitted: recording them would store
 * free text a player did not intend to publish. Recommendation engagement is
 * recorded as a count and a game code that already exists in the public
 * catalog. No amount, balance, bet outcome or authentication data is accepted.
 */
export const ACTIVITY_TYPES = [
  "page_view",
  "game_view",
  "favorite_change",
  "dashboard_change",
  "search",
  "preference_update",
  "feature_engagement",
] as const;

export const activityEventSchema = z.object({
  type: z.enum(ACTIVITY_TYPES),
  /** path only: no query string, no fragment, no user id */
  path: z.string().trim().max(120).regex(/^\/[a-zA-Z0-9/_:-]*$/).optional(),
  gameCode: GAME_CODE.optional(),
  category: z.enum(DISCOVERY_CATEGORIES).optional(),
  /** number of results shown, not the text the player typed */
  resultCount: z.number().int().min(0).max(10000).optional(),
  featureId: SHORT_TOKEN.optional(),
}).strict();

export type ActivityEvent = z.output<typeof activityEventSchema>;

export interface Preferences {
  theme: (typeof THEMES)[number];
  language: (typeof LANGUAGES)[number];
  region: string | null;
  themeIntensity: (typeof THEME_INTENSITIES)[number];
  animationIntensity: (typeof ANIMATION_INTENSITIES)[number];
  dashboardDensity: (typeof DENSITIES)[number];
  accent: (typeof ACCENTS)[number];
  favoriteGames: string[];
  favoriteCategories: (typeof DISCOVERY_CATEGORIES)[number][];
  mutedCategories: (typeof NOTIFICATION_CATEGORIES)[number][];
  notificationTypes: (typeof NOTIFICATION_CATEGORIES)[number][];
  accessibility: { reducedMotion: boolean; highContrast: boolean; fontSize: "small" | "medium" | "large" };
  personalizationEnabled: boolean;
  recommendationsEnabled: boolean;
  dashboardLayout: { id: (typeof DASHBOARD_WIDGETS)[number]; visible: boolean; order: number }[];
}

export function defaultPreferences(): Preferences {
  return {
    theme: "system",
    language: "en",
    region: null,
    themeIntensity: "standard",
    animationIntensity: "system",
    dashboardDensity: "standard",
    accent: "cyan",
    favoriteGames: [],
    favoriteCategories: [],
    mutedCategories: [],
    notificationTypes: [],
    accessibility: { reducedMotion: false, highContrast: false, fontSize: "medium" },
    personalizationEnabled: true,
    recommendationsEnabled: true,
    dashboardLayout: [],
  };
}
