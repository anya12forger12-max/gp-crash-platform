import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPersonalizationService } from "../src/app.js";
import { personalizationEnvSchema } from "../src/env.js";
import { defaultPreferences } from "../src/schema.js";
import { FakeRepo } from "./fake-repo.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SERVICE_TOKEN = "local-service-token-0123456789";
const env = personalizationEnvSchema.parse({
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  SERVICE_TOKEN,
  LOG_LEVEL: "silent",
  MAX_EVENTS_PER_USER_HOUR: 2,
});

describe("personalization service", () => {
  let repo: FakeRepo;
  let app: Awaited<ReturnType<typeof buildPersonalizationService>>["app"];
  const fixedNow = new Date("2026-11-26T12:00:00.000Z");

  beforeEach(async () => {
    repo = new FakeRepo();
    ({ app } = await buildPersonalizationService({ env, repo, now: () => fixedNow }));
  });
  afterEach(async () => {
    await app.close();
  });

  const asUser = (userId: string | null) => (userId ? { "x-user-id": userId } : {});

  it("answers the readiness probe only when the repository can read", async () => {
    const ok = await app.inject({ method: "GET", url: "/ready" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: "ready" });
    expect(repo.preferences.size).toBe(0);
    expect(repo.events).toHaveLength(0);

    const broken = Object.create(repo) as FakeRepo;
    broken.getPreferences = async () => { throw new Error("database down"); };
    const failing = await buildPersonalizationService({ env, repo: broken });
    const res = await failing.app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await failing.app.close();
  });

  it("returns documented defaults for a player who never chose anything", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/personalization/preferences", headers: asUser(USER) });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.preferences).toEqual(defaultPreferences());
    // Reading a screen must not create a stored profile: analytics counts must
    // come from choices, not from page views.
    expect(repo.preferences.size).toBe(0);
    expect(repo.events).toHaveLength(0);
  });

  it("refuses requests without a valid gateway identity", async () => {
    for (const headers of [{}, asUser("not-a-uuid")]) {
      const res = await app.inject({ method: "GET", url: "/v1/personalization/preferences", headers });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHORIZED");
    }
  });

  it("rejects unknown fields, credentials and invalid values", async () => {
    const cases = [
      { userId: OTHER },
      { password: "hunter2" },
      { recoveryCode: "123456" },
      { favoriteGames: ["../../etc/passwd"] },
      { theme: "neon-ultra" },
      { accessibility: { reducedMotion: "yes" } },
    ];
    for (const body of cases) {
      const res = await app.inject({
        method: "PATCH",
        url: "/v1/personalization/preferences",
        headers: asUser(USER),
        payload: body,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
    expect(repo.preferences.size).toBe(0);
  });

  it("persists only the caller's explicit choices and never another player's row", async () => {
    await app.inject({
      method: "PATCH",
      url: "/v1/personalization/preferences",
      headers: asUser(USER),
      payload: { favoriteCategories: ["Table"], recommendationsEnabled: false },
    });
    const own = await app.inject({ method: "GET", url: "/v1/personalization/preferences", headers: asUser(USER) });
    const other = await app.inject({ method: "GET", url: "/v1/personalization/preferences", headers: asUser(OTHER) });
    expect(own.json().data.preferences.favoriteCategories).toEqual(["Table"]);
    expect(own.json().data.preferences.recommendationsEnabled).toBe(false);
    expect(other.json().data.preferences).toEqual(defaultPreferences());
  });

  it("accepts only allowlisted minimal events and applies a per-player budget", async () => {
    const invalid = await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: asUser(USER),
      payload: { type: "search", searchTerm: "secret text", userId: OTHER },
    });
    expect(invalid.statusCode).toBe(400);

    for (let i = 0; i < 2; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/personalization/events",
        headers: asUser(USER),
        payload: { type: "search", resultCount: 3 },
      });
      expect(res.statusCode).toBe(200);
    }
    const limited = await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: asUser(USER),
      payload: { type: "page_view", path: "/discover" },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe("RATE_LIMITED");
    // The other player has an independent budget.
    const other = await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: asUser(OTHER),
      payload: { type: "page_view", path: "/discover" },
    });
    expect(other.statusCode).toBe(200);
  });

  it("erases only the caller's data", async () => {
    await app.inject({
      method: "PATCH",
      url: "/v1/personalization/preferences",
      headers: asUser(USER),
      payload: { favoriteGames: ["crash"] },
    });
    await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: asUser(USER),
      payload: { type: "game_view", gameCode: "crash" },
    });
    await app.inject({
      method: "PATCH",
      url: "/v1/personalization/preferences",
      headers: asUser(OTHER),
      payload: { favoriteGames: ["slot"] },
    });
    const res = await app.inject({ method: "DELETE", url: "/v1/personalization/data", headers: asUser(USER) });
    expect(res.statusCode).toBe(200);
    expect(repo.preferences.has(USER)).toBe(false);
    expect(repo.events.some((e) => e.userId === USER)).toBe(false);
    expect(repo.preferences.get(OTHER)?.favoriteGames).toEqual(["slot"]);
  });

  it("exposes aggregate analytics only with a service token", async () => {
    await repo.savePreferences(USER, { favoriteCategories: ["Table"] });
    const denied = await app.inject({ method: "GET", url: "/internal/analytics" });
    expect(denied.statusCode).toBe(401);
    const res = await app.inject({
      method: "GET",
      url: "/internal/analytics?days=7",
      headers: { "x-service-token": SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.analytics).toMatchObject({
      windowDays: 7,
      profileCount: 1,
      favoriteCategoryCounts: { Table: 1 },
    });
    expect(JSON.stringify(res.json())).not.toContain(USER);
  });

  it("enforces the configured retention window on the internal sweep", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/internal/retention",
      headers: { "x-service-token": SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.retentionDays).toBe(90);
    expect(repo.purgeDays).toBe(90);
  });
});
