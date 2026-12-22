import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { buildPersonalizationService } from "../../services/personalization/src/app.js";
import { personalizationEnvSchema, type PersonalizationEnv } from "../../services/personalization/src/env.js";
import { PgPersonalizationRepository } from "../../services/personalization/src/repo.js";

/**
 * The personalization service against real Postgres and its real HTTP surface.
 *
 * Phase 57 added the service but no integration suite imported it, so the
 * repository check correctly failed. The privacy claims made by the player UI
 * are only meaningful if the boundary is real: a body-supplied user id must be
 * rejected, opening the screen must not create a row, erasure must remove the
 * rows, and the superadmin analytics endpoint must read aggregate database
 * rows rather than a sample. This file exercises exactly those claims.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_DB = DATABASE_URL.split("?")[0]!;
const PERSONALIZATION_DB = `${BASE_DB}?options=-csearch_path%3Dpersonalization`;
const pool = new Pool({
  connectionString: PERSONALIZATION_DB,
  max: 4,
});

const env: PersonalizationEnv = personalizationEnvSchema.parse({
  NODE_ENV: "test",
  PORT: "3023",
  DATABASE_URL: PERSONALIZATION_DB,
  REDIS_URL,
  SERVICE_TOKEN: "integration-service-token-0123456789",
  CORS_ORIGIN: "http://localhost:5173",
  LOG_LEVEL: "silent",
  MAX_EVENTS_PER_USER_HOUR: 1,
});

const SERVICE_TOKEN = env.SERVICE_TOKEN;
const ALPHA = "aaaaaaaa-3333-4333-8111-aaaaaaaa3333";
const BETA = "bbbbbbbb-4444-4444-8222-bbbbbbbb4444";

const userHeaders = (userId: string) => ({ "x-user-id": userId });
const serviceHeaders = () => ({ "x-service-token": SERVICE_TOKEN });

let app: Awaited<ReturnType<typeof buildPersonalizationService>>["app"];

beforeAll(async () => {
  const repo = new PgPersonalizationRepository(pool);
  app = (await buildPersonalizationService({ env, repo })).app;
  await app.ready();
  await pool.query("DELETE FROM activity_events WHERE user_id = ANY($1::uuid[])", [[ALPHA, BETA]]);
  await pool.query("DELETE FROM user_preferences WHERE user_id = ANY($1::uuid[])", [[ALPHA, BETA]]);
});

afterAll(async () => {
  await app?.close();
  await pool.end();
});

describe("personalization service over real Postgres and HTTP", () => {
  it("health is public and unauthenticated", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", service: "personalization" });
  });

  it("rejects a missing or malformed user context before touching the database", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/personalization/preferences" })).statusCode).toBe(401);
    const bad = await app.inject({
      method: "GET",
      url: "/v1/personalization/preferences",
      headers: { "x-user-id": "not-a-uuid" },
    });
    expect(bad.statusCode).toBe(401);
  });

  it("returns documented defaults without creating a persisted profile", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/v1/personalization/preferences",
      headers: userHeaders(ALPHA),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.preferences).toMatchObject({ theme: "system", language: "en" });
    const { rows } = await pool.query("SELECT 1 FROM user_preferences WHERE user_id = $1", [ALPHA]);
    expect(rows).toHaveLength(0);
  });

  it("persists only allowlisted preferences under the gateway-injected identity", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/v1/personalization/preferences",
      headers: userHeaders(ALPHA),
      payload: {
        theme: "dark",
        favoriteCategories: ["Table", "Table"],
        accessibility: { reducedMotion: true },
        personalizationEnabled: true,
        recommendationsEnabled: false,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.preferences).toMatchObject({
      theme: "dark",
      favoriteCategories: ["Table"],
      recommendationsEnabled: false,
    });

    const read = await app.inject({
      method: "GET",
      url: "/v1/personalization/preferences",
      headers: userHeaders(ALPHA),
    });
    expect(read.json().data.preferences).toMatchObject({ theme: "dark", favoriteCategories: ["Table"] });

    const { rows } = await pool.query("SELECT theme, favorite_categories FROM user_preferences WHERE user_id = $1", [ALPHA]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.theme).toBe("dark");
  });

  it("rejects unknown fields so credentials cannot be smuggled into a row", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/v1/personalization/preferences",
      headers: userHeaders(BETA),
      payload: { theme: "light", password: "secret" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("enforces the per-user hourly activity-event budget", async () => {
    const payload = { type: "game_view", path: "/crash", gameCode: "crash" };
    const first = await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: userHeaders(BETA),
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ recorded: true });

    const second = await app.inject({
      method: "POST",
      url: "/v1/personalization/events",
      headers: userHeaders(BETA),
      payload,
    });
    expect(second.statusCode).toBe(429);

    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM activity_events WHERE user_id = $1 AND event_type = 'game_view'",
      [BETA],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("serves real aggregate counts only to a service token", async () => {
    const denied = await app.inject({ method: "GET", url: "/internal/analytics?days=30" });
    expect(denied.statusCode).toBe(401);

    const res = await app.inject({
      method: "GET",
      url: "/internal/analytics?days=30",
      headers: serviceHeaders(),
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data.analytics;
    expect(data).toMatchObject({ windowDays: 30 });
    expect(data.profileCount).toBeGreaterThanOrEqual(1);
    expect(data.eventsByType.game_view).toBeGreaterThanOrEqual(1);
    // A free-text search must never be stored even when the event is allowed.
    expect(Object.keys(data.eventsByType)).not.toContain("search_term");
  });

  it("erases the player's rows and leaves other players untouched", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/v1/personalization/data",
      headers: userHeaders(ALPHA),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ deleted: true });

    const alpha = await pool.query(
      "SELECT (SELECT count(*) FROM user_preferences WHERE user_id = $1) + (SELECT count(*) FROM activity_events WHERE user_id = $1) AS n",
      [ALPHA],
    );
    expect(Number(alpha.rows[0]!.n)).toBe(0);
    const beta = await pool.query("SELECT count(*)::int AS n FROM activity_events WHERE user_id = $1", [BETA]);
    expect(beta.rows[0]!.n).toBe(1);
  });
});
