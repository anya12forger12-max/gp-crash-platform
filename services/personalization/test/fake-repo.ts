import {
  defaultPreferences,
  type ActivityEvent,
  type Preferences,
  type PreferencesPatch,
} from "../src/schema.js";
import { mergePreferences, type Analytics, type PersonalizationRepository } from "../src/repo.js";

/** In-memory implementation for hermetic service tests. */
export class FakeRepo implements PersonalizationRepository {
  readonly preferences = new Map<string, Preferences>();
  readonly events: { userId: string; event: ActivityEvent; at: string }[] = [];
  purgeDays: number | null = null;

  async getPreferences(userId: string): Promise<Preferences | null> {
    return this.preferences.get(userId) ?? null;
  }

  async savePreferences(userId: string, patch: PreferencesPatch): Promise<Preferences> {
    const next = mergePreferences(this.preferences.get(userId) ?? defaultPreferences(), patch);
    this.preferences.set(userId, next);
    return next;
  }

  async resetPreferences(userId: string): Promise<void> {
    this.preferences.delete(userId);
  }

  async insertEvent(userId: string, event: ActivityEvent): Promise<void> {
    this.events.push({ userId, event, at: new Date().toISOString() });
  }

  async countEventsSince(userId: string, since: string): Promise<number> {
    return this.events.filter((e) => e.userId === userId && e.at >= since).length;
  }

  async purgeExpired(retentionDays: number): Promise<number> {
    this.purgeDays = retentionDays;
    const cutoff = Date.now() - retentionDays * 86_400_000;
    const before = this.events.length;
    // Test events are stamped with the real clock; this keeps the fake honest
    // about deleting only old rows.
    const kept = this.events.filter((e) => Date.parse(e.at) >= cutoff);
    this.events.length = 0;
    this.events.push(...kept);
    return before - kept.length;
  }

  async deleteUserData(userId: string): Promise<void> {
    this.preferences.delete(userId);
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i]!.userId === userId) this.events.splice(i, 1);
    }
  }

  async analytics(days: number): Promise<Analytics> {
    const eventsByType: Record<string, number> = {};
    for (const entry of this.events) {
      eventsByType[entry.event.type] = (eventsByType[entry.event.type] ?? 0) + 1;
    }
    const favoriteCategoryCounts: Record<string, number> = {};
    for (const prefs of this.preferences.values()) {
      for (const category of prefs.favoriteCategories) {
        favoriteCategoryCounts[category] = (favoriteCategoryCounts[category] ?? 0) + 1;
      }
    }
    return {
      windowDays: days,
      profileCount: this.preferences.size,
      personalizationEnabled: [...this.preferences.values()].filter((p) => p.personalizationEnabled).length,
      recommendationsEnabled: [...this.preferences.values()].filter((p) => p.recommendationsEnabled).length,
      eventsByType,
      favoriteCategoryCounts,
      dashboardWidgetCounts: {},
    };
  }
}
