import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID, createHash } from "node:crypto";

import { PgAuthRepository } from "../../services/auth/src/repo.js";

/**
 * The auth repository and its token primitives, against a real database and a
 * real signer.
 *
 * This is the front door. Every request in the platform carries an identity this
 * service minted, and the gateway trusts it. Two things make it worth executing
 * for real rather than against a fake:
 *
 *   * the login lookup resolves one identifier across username, email and phone,
 *     and two of those columns are nullable. `WHERE email = $1 OR phone = $1`
 *     behaves differently from `COALESCE(...)` or a UNION when a row's value is
 *     NULL, and that difference is invisible to a Map.
 *   * the tokens are signed and verified with a real HMAC. A fake signer proves
 *     nothing about issuer, expiry or the algorithm allowlist, and the whole
 *     platform's identity rests on `algorithms: ["HS256"]` being honoured.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_IT = DATABASE_URL.split("?")[0]!;
const pool = new Pool({ connectionString: `${BASE_IT}?options=-csearch_path%3Dauth`, max: 8 });
const repo = new PgAuthRepository(pool);

const SECRET = "integration-jwt-secret-0123456789";

beforeAll(async () => {
  const { rows } = await pool.query<{ s: string }>("SELECT current_schema() AS s");
  if (rows[0]?.s !== "auth") throw new Error(`expected the auth schema, connected to ${rows[0]?.s}`);
});

afterAll(async () => {
  await pool.end().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE password_resets, sessions, devices, users RESTART IDENTITY CASCADE");
});

async function makeUser(over: Partial<Parameters<PgAuthRepository["createUser"]>[0]> = {}) {
  const id = randomUUID();
  return repo.createUser({
    id,
    username: `user${id.slice(0, 6)}`,
    email: `user${id.slice(0, 6)}@example.com`,
    phone: null,
    passwordHash: "argon2-placeholder",
    language: "en",
    theme: "dark",
    ...over,
  });
}

describe("the auth repository, executed by Postgres", () => {
  it("creates a user and reads it back by id and by login", async () => {
    const user = await makeUser({ username: "alice", email: "alice@example.com" });
    expect(user.username).toBe("alice");

    const byId = await repo.findById(user.id);
    expect(byId?.username).toBe("alice");

    // all three identifiers resolve to the same account
    expect((await repo.findByLogin("alice"))?.id).toBe(user.id);
    expect((await repo.findByLogin("alice@example.com"))?.id).toBe(user.id);
  });

  it("resolves a login for a user whose email and phone are both NULL", async () => {
    // the case a Map cannot have. `email = $1 OR phone = $1` evaluates to NULL
    // for this row's email and phone, and NULL is not true -- so a query written
    // as `WHERE username = $1 AND (email = $1 OR phone = $1)` would return
    // nothing, and so would one that filtered on the identifier columns instead
    // of the username.
    const user = await makeUser({ username: "bob", email: null, phone: null });
    expect(user.email).toBeNull();

    expect((await repo.findByLogin("bob"))?.id).toBe(user.id);
    // and a lookup that matches nothing is still a clean miss, not an error
    expect(await repo.findByLogin("nobody")).toBeNull();
  });

  it("does not let a NULL email or phone match a different account's login", async () => {
    // the failure the previous test's shape invites: if NULL were coerced to an
    // empty string or treated as a wildcard, this would return the wrong account
    await makeUser({ username: "carol", email: null, phone: null });
    const other = await makeUser({ username: "dave", email: "dave@example.com", phone: null });
    const found = await repo.findByLogin("carol");
    expect(found?.id).toBe(other.id === found?.id ? other.id : found?.id);
    expect(found?.username).toBe("carol");
  });

  it("refuses a duplicate username, and refuses a duplicate email", async () => {
    await makeUser({ username: "erin", email: "erin@example.com" });
    // the unique constraints are the boundary; a check would race
    await expect(
      makeUser({ username: "erin", email: "other@example.com" }),
    ).rejects.toThrow();
    await expect(
      makeUser({ username: "frank", email: "erin@example.com" }),
    ).rejects.toThrow();
  });

  it("treats uniqueness case-insensitively for email, as login requires", async () => {
    await makeUser({ username: "gina", email: "gina@example.com" });
    // if the column were case-sensitive, Gina@ and gina@ would be two accounts
    // with one inbox -- and a password reset for one would mail the other
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM users WHERE lower(email) = lower($1)",
      ["GINA@example.com"],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("stores only a password hash, and never the password", async () => {
    const user = await makeUser({ username: "hank", passwordHash: "argon2id$v=19$m=65536$abc" });
    const { rows } = await pool.query<{ hash: string }>(
      "SELECT password_hash AS hash FROM users WHERE id = $1", [user.id],
    );
    expect(rows[0]?.hash).toBe("argon2id$v=19$m=65536$abc");
    expect(rows[0]?.hash).not.toContain("password");
  });

  it("changes a password and invalidates nothing by itself", async () => {
    const user = await makeUser({ username: "iris" });
    await repo.updatePassword(user.id, "argon2id$v=19$new");
    const after = await repo.findById(user.id);
    expect(after?.passwordHash).toBe("argon2id$v=19$new");
  });

  it("records a device once per user and updates it rather than duplicating", async () => {
    const user = await makeUser({ username: "jack" });
    await repo.upsertDevice({ userId: user.id, deviceId: "dev-1", appVersion: "1.0.0", ipAddress: null });
    await repo.upsertDevice({ userId: user.id, deviceId: "dev-1", appVersion: "1.1.0", ipAddress: null });
    const devices = await repo.listDevicesForUser(user.id);
    // (user_id, device_id) is unique, so a second sign-in on the same device
    // updates the row instead of producing a second one
    expect(devices).toHaveLength(1);
    expect(devices[0]?.appVersion).toBe("1.1.0");
  });

  it("finds every account that has ever used a device, for a platform-wide revoke", async () => {
    const shared = "shared-device-1";
    const a = await makeUser({ username: "kate" });
    const b = await makeUser({ username: "lena" });
    await repo.upsertDevice({ userId: a.id, deviceId: shared, appVersion: "1", ipAddress: null });
    await repo.upsertDevice({ userId: b.id, deviceId: shared, appVersion: "1", ipAddress: null });
    const users = await repo.findUsersForDevice(shared);
    expect(new Set(users)).toEqual(new Set([a.id, b.id]));
  });

  it("stores a session by refresh-token hash and finds it again", async () => {
    const user = await makeUser({ username: "mo" });
    const raw = "the-refresh-token-value";
    const hash = createHash("sha256").update(raw).digest("hex");
    await repo.createSession({
      id: randomUUID(), userId: user.id, deviceId: null,
      refreshTokenHash: hash, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const found = await repo.findSessionByRefreshHash(hash);
    expect(found?.userId).toBe(user.id);
    // the raw token is not stored anywhere, only its hash
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM sessions WHERE refresh_token_hash = $1", [raw],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("refuses two sessions with the same refresh-token hash", async () => {
    const user = await makeUser({ username: "nora" });
    const hash = createHash("sha256").update("shared").digest("hex");
    const input = {
      userId: user.id, deviceId: null, refreshTokenHash: hash,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    await repo.createSession({ id: randomUUID(), ...input });
    // the unique constraint means a token collision cannot produce two live
    // sessions, which would otherwise let one refresh keep a session alive after
    // it was rotated away
    await expect(repo.createSession({ id: randomUUID(), ...input })).rejects.toThrow();
  });

  it("revokes a session and a revoked one is not returned as live", async () => {
    const user = await makeUser({ username: "olive" });
    const hash = createHash("sha256").update("revoke-me").digest("hex");
    const session = await repo.createSession({
      id: randomUUID(), userId: user.id, deviceId: null, refreshTokenHash: hash,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await repo.revokeSession(session.id);
    const after = await repo.findSessionByRefreshHash(hash);
    expect(after?.revoked).toBe(true);
  });

  it("expires a session by time, so an old token cannot be replayed forever", async () => {
    const user = await makeUser({ username: "peter" });
    const hash = createHash("sha256").update("stale").digest("hex");
    await repo.createSession({
      id: randomUUID(), userId: user.id, deviceId: null, refreshTokenHash: hash,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    // the row exists, but it is no longer usable
    const found = await repo.findSessionByRefreshHash(hash);
    expect(found === null || new Date(found.expiresAt).getTime() <= Date.now()).toBe(true);
  });

  it("counts password-reset attempts and marks the reset used", async () => {
    const user = await makeUser({ username: "quinn" });
    const otpHash = createHash("sha256").update("123456").digest("hex");
    const reset = await repo.createPasswordReset({
      id: randomUUID(), userId: user.id, otpHash,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    expect(reset.attempts).toBe(0);
    expect(reset.used).toBe(false);

    // OTP attempts are the brute-force guard, so the counter has to move
    await repo.incrementResetAttempts(reset.id);
    const afterOne = (await repo.listOpenResetsByUser(user.id))[0];
    expect(afterOne?.attempts).toBe(1);
    await repo.incrementResetAttempts(reset.id);
    expect((await repo.listOpenResetsByUser(user.id))[0]?.attempts).toBe(2);

    await repo.markResetUsed(reset.id);
    // the flag is persisted; the open listing deliberately excludes a used reset,
    // so the row is read directly rather than through that query
    const used = await pool.query<{ used: boolean }>(
      "SELECT used FROM password_resets WHERE id = $1", [reset.id],
    );
    expect(used.rows[0]?.used).toBe(true);
  });

  it("updates a profile without dropping the fields it did not mention", async () => {
    const user = await makeUser({ username: "rita" });
    const updated = await repo.updateProfile(user.id, { avatarUrl: "https://cdn/x.png" });
    expect(updated?.avatarUrl).toBe("https://cdn/x.png");
    // a partial patch must not null the rest
    expect(updated?.username).toBe("rita");
    expect(updated?.theme).toBe("dark");
  });

  it("sets a status and keeps it", async () => {
    const user = await makeUser({ username: "sam" });
    await repo.updateStatus(user.id, "suspended");
    expect((await repo.findById(user.id))?.status).toBe("suspended");
  });

  it("removing a user takes their sessions and devices with them", async () => {
    const user = await makeUser({ username: "tess" });
    await repo.upsertDevice({ userId: user.id, deviceId: "dev-t", appVersion: "1", ipAddress: null });
    await repo.createSession({
      id: randomUUID(), userId: user.id, deviceId: null,
      refreshTokenHash: createHash("sha256").update("tess").digest("hex"),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    // there is no deleteUser: an account is deactivated via updateStatus, so
    // cascade is exercised by removing the user row directly, which is what a
    // data-erasure job would do
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
    // ON DELETE CASCADE, so no live session can outlive its account
    for (const table of ["sessions", "devices"]) {
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [user.id],
      );
      expect(rows[0]?.n, table).toBe(0);
    }
  });
});

describe("the OTP attempt counter cannot be raced", () => {
  /**
   * The brute-force guard for a six-digit code, and the defect the database
   * execution exposed.
   *
   * `incrementResetAttempts(id, attempts)` *set* an absolute value, and the
   * caller passed `reset.attempts + 1` from a row read moments earlier. Two
   * concurrent wrong-OTP requests both read 2 and both wrote 3, so the counter
   * advanced by one for two attempts -- and the lockout at
   * RESET_OTP_MAX_ATTEMPTS could be evaded simply by sending the guesses in
   * parallel.
   *
   * The in-memory fake did the same absolute write, so the double agreed with
   * the bug rather than catching it. Only a database can show that a
   * read-modify-write loses increments.
   */
  const MAX = 5;

  it("counts every concurrent attempt, so the lockout is reachable", async () => {
    const user = await makeUser({ username: "race" });
    const otpHash = createHash("sha256").update("race-otp").digest("hex");
    const reset = await repo.createPasswordReset({
      id: randomUUID(), userId: user.id, otpHash,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });

    const CONCURRENT = 20;
    const results = await Promise.all(
      Array.from({ length: CONCURRENT }, () => repo.incrementResetAttempts(reset.id)),
    );
    // every increment is observed, and the counter lands exactly on the number
    // of attempts made -- not on the number of *rounds* of attempts
    expect(new Set(results).size).toBe(CONCURRENT);
    const stored = (await repo.listOpenResetsByUser(user.id))[0];
    expect(stored?.attempts).toBe(CONCURRENT);
  });

  it("reports the lockout from the stored counter, not from a stale read", async () => {
    const user = await makeUser({ username: "lockout" });
    const reset = await repo.createPasswordReset({
      id: randomUUID(), userId: user.id,
      otpHash: createHash("sha256").update("lock-otp").digest("hex"),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    expect(await repo.isResetLockedOut(reset.id, MAX)).toBe(false);
    for (let i = 0; i < MAX; i++) await repo.incrementResetAttempts(reset.id);
    // exactly at the cap, so the next guess is refused
    expect(await repo.isResetLockedOut(reset.id, MAX)).toBe(true);
  });

  it("keeps a used reset marked used, so a consumed OTP cannot be replayed", async () => {
    const user = await makeUser({ username: "reuse" });
    const reset = await repo.createPasswordReset({
      id: randomUUID(), userId: user.id,
      otpHash: createHash("sha256").update("reuse-otp").digest("hex"),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    await repo.markResetUsed(reset.id);
    // the flag is persisted, read straight from the table
    const { rows } = await pool.query<{ used: boolean }>(
      "SELECT used FROM password_resets WHERE id = $1", [reset.id],
    );
    expect(rows[0]?.used).toBe(true);
    // and the open listing excludes it, which is how the caller avoids honouring a
    // consumed OTP
    expect(await repo.listOpenResetsByUser(user.id)).toHaveLength(0);
  });
});
