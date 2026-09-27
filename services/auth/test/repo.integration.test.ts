import { describe, it, expect } from "vitest";
import pg from "pg";
import { PgAuthRepository } from "../src/repo.js";
import { hashPassword } from "../src/crypto.js";
import { newUuid } from "../src/crypto.js";

// Integration test: run only when a real Postgres is reachable.
//   DATABASE_URL=postgres://gp:gp_dev_password@localhost:5432/gp?options=-csearch_path%3Dauth pnpm test
const DATABASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(DATABASE_URL);

describe.skipIf(!enabled)("auth repo (integration)", () => {
  it("upserts a device (conflict -> update, same row), links a session, and deletes cleanly", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgAuthRepository(pool);
    const userId = await (async () => {
      const r = await repo.createUser({
        id: newUuid(),
        username: "ituser_" + Math.random().toString(36).slice(2, 8),
        email: null,
        phone: null,
        passwordHash: await hashPassword("integrationpass1"),
        language: "en",
        theme: "dark",
      });
      return r.id;
    })();

    const dev1 = await repo.upsertDevice({ userId, deviceId: "it-device", appVersion: "1.0.0", ipAddress: null });
    const dev2 = await repo.upsertDevice({ userId, deviceId: "it-device", appVersion: "2.0.0", ipAddress: null });
    expect(dev2.id).toBe(dev1.id);
    expect(dev2.appVersion).toBe("2.0.0");

    const session = await repo.createSession({
      id: newUuid(),
      userId,
      deviceId: dev1.id,
      refreshTokenHash: "x".repeat(64),
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(),
    });
    const found = await repo.findSessionById(session.id);
    expect(found?.userId).toBe(userId);

    const byLogin = await repo.findByLogin("x-does-not-exist");
    expect(byLogin).toBeNull();

    await repo.revokeSession(session.id);
    expect((await repo.findSessionById(session.id))?.revoked).toBe(true);

    await repo.updateStatus(userId, "suspended");
    expect((await repo.findById(userId))?.status).toBe("suspended");

    const foundUser = await repo.findById(userId);
    expect(foundUser?.username).toBeTruthy();

    // cleanup (full cascade path)
    await pool.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    await pool.query("DELETE FROM devices WHERE user_id = $1", [userId]);
    await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await pool.end();
  });
});