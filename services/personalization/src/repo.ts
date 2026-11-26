import type { Pool } from "pg";
import { defaultPreferences, type ActivityEvent, type Preferences, type PreferencesPatch } from "./schema.js";

/**
 * Storage boundary for player-owned preferences and minimal activity events.
 *
 * Ownership is enforced by the `user_id` primary key / column; there is no
 * route that accepts a target user id from a caller. Reads and writes use the
 * gateway-injected identity only.
 */
export interface PersonalizationRepository {
  getPreferences(userId: string): Promise<Preferences | null>;
  savePreferences(userId: string, patch: PreferencesPatch): Promise<Preferences>;
  resetPreferences(userId: string): Promise<void>;
  insertEvent(userId: string, event: ActivityEvent): Promise<void>;
  countEventsSince(userId: string, since: string): Promise<number>;
  purgeExpired(retentionDays: number): Promise<number>;
  deleteUserData(userId: string): Promise<void>;
  analytics(days: number): Promise<Analytics>;
}

export interface Analytics {
  windowDays: number;
  profileCount: number;
  personalizationEnabled: number;
  recommendationsEnabled: number;
  eventsByType: Record<string, number>;
  favoriteCategoryCounts: Record<string, number>;
  dashboardWidgetCounts: Record<string, number>;
}

/** Merge a validated patch onto defaults; never spread unknown keys. */
export function mergePreferences(base: Preferences, patch: PreferencesPatch): Preferences {
  const next: Preferences = {
    theme: patch.theme ?? base.theme,
    language: patch.language ?? base.language,
    region: patch.region === undefined ? base.region : patch.region,
    themeIntensity: patch.themeIntensity ?? base.themeIntensity,
    animationIntensity: patch.animationIntensity ?? base.animationIntensity,
    dashboardDensity: patch.dashboardDensity ?? base.dashboardDensity,
    accent: patch.accent ?? base.accent,
    favoriteGames: patch.favoriteGames === undefined ? [...base.favoriteGames] : [...new Set(patch.favoriteGames)],
    favoriteCategories: patch.favoriteCategories === undefined
      ? [...base.favoriteCategories]
      : [...new Set(patch.favoriteCategories)],
    mutedCategories: patch.mutedCategories === undefined
      ? [...base.mutedCategories]
      : [...new Set(patch.mutedCategories)],
    notificationTypes: patch.notificationTypes === undefined
      ? [...base.notificationTypes]
      : [...new Set(patch.notificationTypes)],
    accessibility: {
      reducedMotion: patch.accessibility?.reducedMotion ?? base.accessibility.reducedMotion,
      highContrast: patch.accessibility?.highContrast ?? base.accessibility.highContrast,
      fontSize: patch.accessibility?.fontSize ?? base.accessibility.fontSize,
    },
    personalizationEnabled: patch.personalizationEnabled ?? base.personalizationEnabled,
    recommendationsEnabled: patch.recommendationsEnabled ?? base.recommendationsEnabled,
    dashboardLayout: patch.dashboardLayout === undefined
      ? base.dashboardLayout.map((w) => ({ ...w }))
      : patch.dashboardLayout.map((w) => ({ ...w })).sort((a, b) => a.order - b.order),
  };
  return next;
}

type PrefRow = {
  theme: string;
  language: string;
  region: string | null;
  theme_intensity: string;
  animation_intensity: string;
  dashboard_density: string;
  accent: string;
  favorite_games: unknown;
  favorite_categories: unknown;
  muted_categories: unknown;
  notification_types: unknown;
  accessibility: unknown;
  personalization_enabled: boolean;
  recommendations_enabled: boolean;
  dashboard_layout: unknown;
};

const arrayOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

function fromRow(row: PrefRow): Preferences {
  const defaults = defaultPreferences();
  const accessibility = (row.accessibility ?? {}) as Record<string, unknown>;
  return {
    theme: (row.theme as Preferences["theme"]) ?? defaults.theme,
    language: (row.language as Preferences["language"]) ?? defaults.language,
    region: row.region,
    themeIntensity: (row.theme_intensity as Preferences["themeIntensity"]) ?? defaults.themeIntensity,
    animationIntensity: (row.animation_intensity as Preferences["animationIntensity"]) ?? defaults.animationIntensity,
    dashboardDensity: (row.dashboard_density as Preferences["dashboardDensity"]) ?? defaults.dashboardDensity,
    accent: (row.accent as Preferences["accent"]) ?? defaults.accent,
    favoriteGames: arrayOf(row.favorite_games),
    favoriteCategories: arrayOf(row.favorite_categories) as Preferences["favoriteCategories"],
    mutedCategories: arrayOf(row.muted_categories) as Preferences["mutedCategories"],
    notificationTypes: arrayOf(row.notification_types) as Preferences["notificationTypes"],
    accessibility: {
      reducedMotion: accessibility.reducedMotion === true,
      highContrast: accessibility.highContrast === true,
      fontSize: (accessibility.fontSize as Preferences["accessibility"]["fontSize"]) ?? "medium",
    },
    personalizationEnabled: row.personalization_enabled !== false,
    recommendationsEnabled: row.recommendations_enabled !== false,
    dashboardLayout: Array.isArray(row.dashboard_layout)
      ? (row.dashboard_layout as Preferences["dashboardLayout"])
      : [],
  };
}

export class PgPersonalizationRepository implements PersonalizationRepository {
  constructor(private readonly pool: Pool) {}

  async getPreferences(userId: string): Promise<Preferences | null> {
    const { rows } = await this.pool.query<PrefRow>(
      "SELECT * FROM user_preferences WHERE user_id = $1",
      [userId],
    );
    return rows[0] ? fromRow(rows[0]) : null;
  }

  async savePreferences(userId: string, patch: PreferencesPatch): Promise<Preferences> {
    const current = (await this.getPreferences(userId)) ?? defaultPreferences();
    const next = mergePreferences(current, patch);
    await this.pool.query(
      `INSERT INTO user_preferences (
        user_id, theme, language, region, theme_intensity, animation_intensity,
        dashboard_density, accent, favorite_games, favorite_categories,
        muted_categories, notification_types, accessibility, personalization_enabled,
        recommendations_enabled, dashboard_layout
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (user_id) DO UPDATE SET
        theme = EXCLUDED.theme, language = EXCLUDED.language, region = EXCLUDED.region,
        theme_intensity = EXCLUDED.theme_intensity, animation_intensity = EXCLUDED.animation_intensity,
        dashboard_density = EXCLUDED.dashboard_density, accent = EXCLUDED.accent,
        favorite_games = EXCLUDED.favorite_games, favorite_categories = EXCLUDED.favorite_categories,
        muted_categories = EXCLUDED.muted_categories, notification_types = EXCLUDED.notification_types,
        accessibility = EXCLUDED.accessibility, personalization_enabled = EXCLUDED.personalization_enabled,
        recommendations_enabled = EXCLUDED.recommendations_enabled, dashboard_layout = EXCLUDED.dashboard_layout,
        updated_at = now()`,
      [
        userId, next.theme, next.language, next.region, next.themeIntensity, next.animationIntensity,
        next.dashboardDensity, next.accent, JSON.stringify(next.favoriteGames),
        JSON.stringify(next.favoriteCategories), JSON.stringify(next.mutedCategories),
        JSON.stringify(next.notificationTypes), JSON.stringify(next.accessibility),
        next.personalizationEnabled, next.recommendationsEnabled, JSON.stringify(next.dashboardLayout),
      ],
    );
    return next;
  }

  async resetPreferences(userId: string): Promise<void> {
    await this.pool.query("DELETE FROM user_preferences WHERE user_id = $1", [userId]);
  }

  async insertEvent(userId: string, event: ActivityEvent): Promise<void> {
    await this.pool.query(
      `INSERT INTO activity_events (user_id, event_type, path, game_code, category, result_count, feature_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [userId, event.type, event.path ?? null, event.gameCode ?? null, event.category ?? null,
        event.resultCount ?? null, event.featureId ?? null],
    );
  }

  async countEventsSince(userId: string, since: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM activity_events WHERE user_id = $1 AND created_at >= $2",
      [userId, since],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async purgeExpired(retentionDays: number): Promise<number> {
    const { rowCount } = await this.pool.query(
      "DELETE FROM activity_events WHERE created_at < now() - ($1::int * interval '1 day')",
      [retentionDays],
    );
    return rowCount ?? 0;
  }

  async deleteUserData(userId: string): Promise<void> {
    // A transaction must hold ONE connection; using pool.query for BEGIN and
    // the deletes could spread them across connections and delete nothing.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM activity_events WHERE user_id = $1", [userId]);
      await client.query("DELETE FROM user_preferences WHERE user_id = $1", [userId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async analytics(days: number): Promise<Analytics> {
    const [counts, events, categories, widgets] = await Promise.all([
      this.pool.query<{ total: string; personalized: string; recommendations: string }>(
        `SELECT count(*)::text AS total,
                count(*) FILTER (WHERE personalization_enabled)::text AS personalized,
                count(*) FILTER (WHERE recommendations_enabled)::text AS recommendations
         FROM user_preferences`,
      ),
      this.pool.query<{ event_type: string; count: string }>(
        `SELECT event_type, count(*)::text AS count FROM activity_events
         WHERE created_at >= now() - ($1::int * interval '1 day') GROUP BY event_type`,
        [days],
      ),
      this.pool.query<{ category: string; count: string }>(
        "SELECT category, count(*)::text AS count FROM user_preferences, jsonb_array_elements_text(favorite_categories) AS category GROUP BY category",
      ),
      this.pool.query<{ widget: string; count: string }>(
        `SELECT elem->>'id' AS widget, count(*)::text AS count FROM user_preferences,
                jsonb_array_elements(dashboard_layout) AS elem
         WHERE elem->>'visible' = 'true' GROUP BY widget`,
      ),
    ]);
    return {
      windowDays: days,
      profileCount: Number(counts.rows[0]?.total ?? 0),
      personalizationEnabled: Number(counts.rows[0]?.personalized ?? 0),
      recommendationsEnabled: Number(counts.rows[0]?.recommendations ?? 0),
      eventsByType: Object.fromEntries(events.rows.map((r) => [r.event_type, Number(r.count)])),
      favoriteCategoryCounts: Object.fromEntries(categories.rows.map((r) => [r.category, Number(r.count)])),
      dashboardWidgetCounts: Object.fromEntries(widgets.rows.map((r) => [r.widget, Number(r.count)])),
    };
  }
}
