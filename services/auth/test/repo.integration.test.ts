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
  it("claims cross-identifier registrations atomically under concurrency", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgAuthRepository(pool);
    const suffix = Math.random().toString(36).slice(2, 8);
    const phone = "+1 (415) 555-" + suffix.padStart(4, "0");
    const digits = phone.replace(/[^0-9]/g, "");
    const passwordHash = await hashPassword("integrationpass1");
    const results = await Promise.all([
      repo.createUserIfUnused({
        id: newUuid(), username: digits, email: null, phone: null,
        passwordHash, language: "en", theme: "dark",
      }),
      repo.createUserIfUnused({
        id: newUuid(), username: "phoner_" + suffix, email: null, phone,
        passwordHash, language: "en", theme: "dark",
      }),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const winner = results.find((r) => r !== null)!;
    await pool.query("DELETE FROM users WHERE id = $1", [winner.id]);
    await pool.end();
  });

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

  it("canonicalises identifiers and resolves ambiguous logins by explicit priority", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgAuthRepository(pool);
    const tag = Math.random().toString(36).slice(2, 10);
    const username = `login_${tag}`;
    const email = `Casey_${tag}@Example.COM`;
    const phone = `+1 (415) 555-${Math.floor(Math.random() * 9000 + 1000)}`;
    const canonicalPhone = `+1415555${phone.slice(-4)}`;
    const first = await repo.createUser({
      id: newUuid(),
      username,
      email,
      phone,
      passwordHash: await hashPassword("integrationpass1"),
      language: "en",
      theme: "dark",
    });
    // This account's email is the first account's username: the old unordered
    // OR query could return either one for the login "login_<tag>".
    const second = await repo.createUser({
      id: newUuid(),
      username: `loginmail_${tag}`,
      email: `${username}@example.com`,
      phone: null,
      passwordHash: await hashPassword("integrationpass1"),
      language: "en",
      theme: "dark",
    });

    try {
      expect(first.email).toBe(email.toLowerCase());
      expect(first.phone).toBe(canonicalPhone);
      expect((await repo.findByLogin(email.toUpperCase()))?.id).toBe(first.id);
      expect((await repo.findByLogin(phone))?.id).toBe(first.id);
      expect((await repo.findByLogin(username))?.id).toBe(first.id);
      expect((await repo.findByLogin(`${username}@example.com`))?.id).toBe(second.id);
      expect(await repo.emailExists(email.toLowerCase())).toBe(true);
      expect(await repo.phoneExists(canonicalPhone.replace(/[() -]/g, ""))).toBe(true);
      expect(await repo.usernameExists(username)).toBe(true);
    } finally {
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[first.id, second.id]]);
      await pool.end();
    }
  });
});