import type { Pool } from "pg";
import type { AcceptedDocuments } from "@gp/shared-types";
import {
  canonicalEmail,
  canonicalPhone,
  canonicalUsername,
  loginCandidates,
  normalizedPhoneSql,
} from "./identity.js";

export type UserStatus = "active" | "suspended" | "deleted" | "dormant";

export interface AuthUserRow {
  id: string;
  username: string;
  email: string | null;
  phone: string | null;
  passwordHash: string;
  status: UserStatus;
  role: string;
  language: string;
  theme: string;
  avatarUrl: string | null;
  lastActivityAt: string;
  dormantAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthDeviceRow {
  id: string;
  userId: string;
  deviceId: string;
  appVersion: string;
  ipAddress: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface AuthSessionRow {
  id: string;
  userId: string;
  deviceId: string | null;
  refreshTokenHash: string;
  expiresAt: string;
  revoked: boolean;
  createdAt: string;
}

export interface PasswordResetRow {
  id: string;
  userId: string;
  otpHash: string;
  attempts: number;
  expiresAt: string;
  used: boolean;
  createdAt: string;
}

/**
 * Auth data-access contract. Implemented by:
 *  - PgAuthRepository (services/auth/src/pg-repo.ts) — real Postgres pool.
 *  - test fake — in-memory, so the Fastify factory is fully testable.
 * Row timestamps are ISO-8601 strings (TIMESTAMPTZ).
 */
export interface AuthRepository {
  // users
  findByLogin(login: string): Promise<AuthUserRow | null>;
  findById(id: string): Promise<AuthUserRow | null>;
  createUser(input: {
    id: string;
    username: string;
    email: string | null;
    phone: string | null;
    passwordHash: string;
    language: string;
    theme: string;
  }): Promise<AuthUserRow>;
  /** Atomically claim all three identifiers; returns null if any is in use. */
  createUserIfUnused(input: {
    id: string;
    username: string;
    email: string | null;
    phone: string | null;
    passwordHash: string;
    language: string;
    theme: string;
  }): Promise<AuthUserRow | null>;
  updatePassword(userId: string, passwordHash: string): Promise<void>;
  updateProfile(userId: string, patch: { username?: string; avatarUrl?: string | null }): Promise<AuthUserRow | null>;
  updateSettings(userId: string, patch: { language?: string; theme?: string }): Promise<AuthUserRow | null>;
  updateStatus(userId: string, status: UserStatus): Promise<void>;
  updateLastActivity(userId: string): Promise<void>;
  listInactiveSince(since: string): Promise<AuthUserRow[]>;
  deleteUser(userId: string): Promise<void>;
  usernameExists(username: string): Promise<boolean>;
  emailExists(email: string): Promise<boolean>;
  phoneExists(phone: string): Promise<boolean>;

  // consent to the legal documents (append-only; the latest row is current)
  recordConsent(input: { userId: string; termsVersion: string; privacyVersion: string }): Promise<void>;
  latestConsent(userId: string): Promise<AcceptedDocuments | null>;

  // devices
  upsertDevice(input: {
    userId: string;
    deviceId: string;
    appVersion: string;
    ipAddress: string | null;
  }): Promise<AuthDeviceRow>;
  findDeviceByKey(userId: string, deviceId: string): Promise<AuthDeviceRow | null>;
  findUsersForDevice(deviceId: string): Promise<string[]>;
  listDevicesForUser(userId: string): Promise<AuthDeviceRow[]>;

  // sessions
  createSession(input: {
    id: string;
    userId: string;
    deviceId: string | null;
    refreshTokenHash: string;
    expiresAt: string;
  }): Promise<AuthSessionRow>;
  findSessionByRefreshHash(refreshTokenHash: string): Promise<AuthSessionRow | null>;
  findSessionById(id: string): Promise<AuthSessionRow | null>;
  listSessionsByUser(userId: string): Promise<AuthSessionRow[]>;
  /** Compare-and-swap rotation; false means the token was already rotated (reuse). */
  rotateSession(id: string, expectedHash: string, refreshTokenHash: string, expiresAt: string): Promise<boolean>;
  revokeSession(id: string): Promise<void>;
  revokeAllSessions(userId: string): Promise<void>;

  // password reset
  createPasswordReset(input: {
    id: string;
    userId: string;
    otpHash: string;
    expiresAt: string;
  }): Promise<PasswordResetRow>;
  listOpenResetsByUser(userId: string): Promise<PasswordResetRow[]>;
  markResetUsed(id: string): Promise<void>;
  incrementResetAttempts(id: string): Promise<number>;
  /**
   * Atomically claim one attempt against the budget, returning the new count, or
   * `null` when the budget is already spent.
   *
   * The budget has to be claimed in the database rather than checked by the caller.
   * A caller that reads `attempts` and only then decides is reading a value that every
   * concurrent request also read, so a burst of parallel guesses all pass the gate
   * before any of them has been counted: the increment was atomic but the *limit* was
   * not, and the attacker chose the concurrency that defeated it.
   *
   * Folding the test into the UPDATE makes the row lock do the serialising, so exactly
   * `max` attempts can ever be evaluated for one reset.
   */
  claimResetAttempt(id: string, max: number): Promise<number | null>;
  isResetLockedOut(id: string, max: number): Promise<boolean>;
}

const ROW_USER = "id, username, email, phone, password_hash, status, role, language, theme, avatar_url, last_activity_at, dormant_at, created_at, updated_at";

function rowToUser(r: Record<string, unknown>): AuthUserRow {
  return {
    id: String(r.id),
    username: String(r.username),
    email: r.email == null ? null : String(r.email),
    phone: r.phone == null ? null : String(r.phone),
    passwordHash: String(r.password_hash),
    status: (String(r.status) as UserStatus) || "active",
    role: String(r.role),
    language: String(r.language),
    theme: String(r.theme),
    avatarUrl: r.avatar_url == null ? null : String(r.avatar_url),
    lastActivityAt: new Date(r.last_activity_at as string).toISOString(),
    dormantAt: r.dormant_at == null ? null : new Date(r.dormant_at as string).toISOString(),
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

function rowToSession(r: Record<string, unknown>): AuthSessionRow {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    deviceId: r.device_id == null ? null : String(r.device_id),
    refreshTokenHash: String(r.refresh_token_hash),
    expiresAt: new Date(r.expires_at as string).toISOString(),
    revoked: Boolean(r.revoked),
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}

function rowToDevice(r: Record<string, unknown>): AuthDeviceRow {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    deviceId: String(r.device_id),
    appVersion: String(r.app_version),
    ipAddress: r.ip_address == null ? null : String(r.ip_address),
    lastSeenAt: r.last_seen_at == null ? null : new Date(r.last_seen_at as string).toISOString(),
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}

/** Postgres-backed repository (pg Pool). Auth tables live in the `public`/app schema per 03_DATABASE.md. */
export class PgAuthRepository implements AuthRepository {
  constructor(private readonly pool: Pool) {}

  private async one<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T | null> {
    const res = await this.pool.query(sql, params);
    if (!res.rows[0]) return null;
    return res.rows[0] as T;
  }

  async findByLogin(login: string): Promise<AuthUserRow | null> {
    const c = loginCandidates(login);
    // Explicit identifier priority + stable tie-break. An unordered OR across
    // three columns returned whichever row the planner happened to find first,
    // so a login matching one account's username and another's email could
    // authenticate either account depending on the query plan.
    const r = await this.one<Record<string, unknown>>(
      `SELECT ${ROW_USER} FROM users
        WHERE username = $1
           OR lower(email) = $2
           OR ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql("$3")}
        ORDER BY CASE
                   WHEN username = $1 THEN 0
                   WHEN lower(email) = $2 THEN 1
                   ELSE 2
                 END, created_at ASC, id ASC
        LIMIT 1`,
      [c.username, c.email, c.phone],
    );
    return r ? rowToUser(r) : null;
  }

  async findById(id: string): Promise<AuthUserRow | null> {
    const r = await this.one<Record<string, unknown>>(`SELECT ${ROW_USER} FROM users WHERE id = $1`, [id]);
    return r ? rowToUser(r) : null;
  }

  async createUser(input: { id: string; username: string; email: string | null; phone: string | null; passwordHash: string; language: string; theme: string }): Promise<AuthUserRow> {
    const res = await this.pool.query(
      `INSERT INTO users (id, username, email, phone, password_hash, status, role, language, theme, avatar_url, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'active','player',$6,$7,NULL,now(),now())
       RETURNING ${ROW_USER}`,
      [
        input.id,
        canonicalUsername(input.username),
        input.email === null ? null : canonicalEmail(input.email),
        input.phone === null ? null : canonicalPhone(input.phone),
        input.passwordHash,
        input.language,
        input.theme,
      ],
    );
    return rowToUser(res.rows[0] as Record<string, unknown>);
  }

  async createUserIfUnused(input: {
    id: string;
    username: string;
    email: string | null;
    phone: string | null;
    passwordHash: string;
    language: string;
    theme: string;
  }): Promise<AuthUserRow | null> {
    const username = canonicalUsername(input.username);
    const email = input.email === null ? null : canonicalEmail(input.email);
    const phone = input.phone === null ? null : canonicalPhone(input.phone);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Advisory locks are keyed by the canonical identifier itself, so a
      // username and another account's formatted phone contend on the same
      // key. Sort to give concurrent registrations a stable lock order.
      const identifiers = [...new Set([username, email, phone].filter((v): v is string => Boolean(v)))].sort();
      for (const identifier of identifiers) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [identifier]);
      }
      // Cross-identifier registration checks BOTH sides of every possible
      // conflict. Checking `username=$1` plus `phone=$phone` only finds a
      // phone colliding with a phone; it misses a username occupied by another
      // account's phone (and the analogous email/username conflicts). The same
      // advisory keys are held above, so check-then-insert remains atomic.
      const matchClauses = identifiers.map((_, index) => {
        const param = `$${index + 1}`;
        return `(username = ${param}
                 OR (email IS NOT NULL AND lower(email) = ${param})
                 OR (phone IS NOT NULL AND ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql(param)}))`;
      });
      // `identifiers` always contains at least `username`; `0` is a type-safe
      // impossible branch, never a query without an explicit WHERE clause.
      const collision = await client.query(
        `SELECT 1 FROM users WHERE ${matchClauses.join(" OR ") || "0"} LIMIT 1`,
        identifiers,
      );
      if (collision.rowCount) {
        await client.query("ROLLBACK");
        return null;
      }
      const res = await client.query(
        `INSERT INTO users (id, username, email, phone, password_hash, status, role, language, theme, avatar_url, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'active','player',$6,$7,NULL,now(),now())
         RETURNING ${ROW_USER}`,
        [input.id, username, email, phone, input.passwordHash, input.language, input.theme],
      );
      await client.query("COMMIT");
      return rowToUser(res.rows[0] as Record<string, unknown>);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.pool.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [passwordHash, userId]);
  }

  async updateProfile(userId: string, patch: { username?: string; avatarUrl?: string | null }): Promise<AuthUserRow | null> {
    const cols: string[] = ["updated_at = now()"];
    const params: unknown[] = [userId];
    if (patch.username !== undefined) {
      params.push(patch.username);
      cols.push(`username = $${params.length}`);
    }
    if (patch.avatarUrl !== undefined) {
      params.push(patch.avatarUrl);
      cols.push(`avatar_url = $${params.length}`);
    }
    const res = await this.pool.query(`UPDATE users SET ${cols.join(", ")} WHERE id = $1 RETURNING ${ROW_USER}`, params);
    return res.rows[0] ? rowToUser(res.rows[0] as Record<string, unknown>) : null;
  }

  async updateSettings(userId: string, patch: { language?: string; theme?: string }): Promise<AuthUserRow | null> {
    const cols: string[] = ["updated_at = now()"];
    const params: unknown[] = [userId];
    if (patch.language !== undefined) {
      params.push(patch.language);
      cols.push(`language = $${params.length}`);
    }
    if (patch.theme !== undefined) {
      params.push(patch.theme);
      cols.push(`theme = $${params.length}`);
    }
    const res = await this.pool.query(`UPDATE users SET ${cols.join(", ")} WHERE id = $1 RETURNING ${ROW_USER}`, params);
    return res.rows[0] ? rowToUser(res.rows[0] as Record<string, unknown>) : null;
  }

  async updateStatus(userId: string, status: UserStatus): Promise<void> {
    await this.pool.query("UPDATE users SET status = $1, updated_at = now() WHERE id = $2", [status, userId]);
  }

  async updateLastActivity(userId: string): Promise<void> {
    await this.pool.query("UPDATE users SET last_activity_at = now(), updated_at = now() WHERE id = $1", [userId]);
  }

  async listInactiveSince(since: string): Promise<AuthUserRow[]> {
    const res = await this.pool.query(`SELECT ${ROW_USER} FROM users WHERE status = 'active' AND last_activity_at < $1`, [since]);
    return res.rows.map((r) => rowToUser(r as Record<string, unknown>));
  }

  async deleteUser(userId: string): Promise<void> {
    // GDPR right-to-erasure: anonymise PII, revoke all sessions/devices/resets,
    // and mark the account closed. Financial ledger rows are retained (with
    // user_id retained for audit) — only the identity data is erased.
    // The auth schema creates `sessions`, `devices` and `password_resets`;
    // the auth_* names never existed, so the first DELETE threw and account
    // closure returned 500 with the player's identity data still intact.
    await this.pool.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    await this.pool.query("DELETE FROM devices WHERE user_id = $1", [userId]);
    await this.pool.query("DELETE FROM password_resets WHERE user_id = $1", [userId]);
    await this.pool.query(
      "UPDATE users SET status = 'deleted', username = NULL, email = NULL, phone = NULL, avatar_url = NULL, updated_at = now() WHERE id = $1",
      [userId],
    );
  }

  /**
   * One canonical value is checked against ALL identifier columns, not just
   * the column the caller thinks it belongs to. Otherwise a new account could
   * register `username = victim@example.com` while the victim owns that email,
   * and `findByLogin` would have two legitimate-looking owners for one login.
   */
  private async identifierExists(canonical: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM users
        WHERE username = $1
           OR lower(email) = $1
           OR ${normalizedPhoneSql("phone")} = $1
        LIMIT 1`,
      [canonical],
    );
    return res.rowCount !== null && res.rowCount > 0;
  }

  async usernameExists(username: string): Promise<boolean> {
    return this.identifierExists(canonicalUsername(username));
  }

  async emailExists(email: string): Promise<boolean> {
    return this.identifierExists(canonicalEmail(email));
  }

  async phoneExists(phone: string): Promise<boolean> {
    return this.identifierExists(canonicalPhone(phone));
  }

  /** Append an acceptance; it never rewrites an earlier one. */
  async recordConsent(input: { userId: string; termsVersion: string; privacyVersion: string }): Promise<void> {
    await this.pool.query(
      `INSERT INTO user_consents (user_id, terms_version, privacy_version) VALUES ($1, $2, $3)`,
      [input.userId, input.termsVersion, input.privacyVersion],
    );
  }

  async latestConsent(userId: string): Promise<AcceptedDocuments | null> {
    const res = await this.pool.query<AcceptedDocuments>(
      `SELECT terms_version AS "termsVersion", privacy_version AS "privacyPolicyVersion"
         FROM user_consents WHERE user_id = $1
        ORDER BY accepted_at DESC, id DESC LIMIT 1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async upsertDevice(input: { userId: string; deviceId: string; appVersion: string; ipAddress: string | null }): Promise<AuthDeviceRow> {
    const res = await this.pool.query(
      `INSERT INTO devices (id, user_id, device_id, app_version, ip_address, last_seen_at, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::inet, now(), now())
       ON CONFLICT (user_id, device_id)
       DO UPDATE SET app_version = EXCLUDED.app_version, ip_address = EXCLUDED.ip_address, last_seen_at = now()
       RETURNING id, user_id, device_id, app_version, ip_address, last_seen_at, created_at`,
      [input.userId, input.deviceId, input.appVersion, input.ipAddress],
    );
    return rowToDevice(res.rows[0] as Record<string, unknown>);
  }

  async findUsersForDevice(deviceId: string): Promise<string[]> {
    const res = await this.pool.query("SELECT DISTINCT user_id FROM devices WHERE device_id = $1", [deviceId]);
    return (res.rows as Array<{ user_id: string }>).map((r) => String(r.user_id));
  }

  async listDevicesForUser(userId: string): Promise<AuthDeviceRow[]> {
    const res = await this.pool.query(
      "SELECT id, user_id, device_id, app_version, ip_address, last_seen_at, created_at FROM devices WHERE user_id = $1 ORDER BY last_seen_at DESC NULLS LAST",
      [userId],
    );
    return (res.rows as Array<Record<string, unknown>>).map(rowToDevice);
  }

  async findDeviceByKey(userId: string, deviceId: string): Promise<AuthDeviceRow | null> {
    const r = await this.one<Record<string, unknown>>(
      "SELECT id, user_id, device_id, app_version, ip_address, last_seen_at, created_at FROM devices WHERE user_id = $1 AND device_id = $2 LIMIT 1",
      [userId, deviceId],
    );
    return r ? rowToDevice(r) : null;
  }

  async createSession(input: { id: string; userId: string; deviceId: string | null; refreshTokenHash: string; expiresAt: string }): Promise<AuthSessionRow> {
    const res = await this.pool.query(
      `INSERT INTO sessions (id, user_id, device_id, refresh_token_hash, expires_at, revoked, created_at)
       VALUES ($1,$2,$3,$4,$5,false,now()) RETURNING id, user_id, device_id, refresh_token_hash, expires_at, revoked, created_at`,
      [input.id, input.userId, input.deviceId, input.refreshTokenHash, input.expiresAt],
    );
    return rowToSession(res.rows[0] as Record<string, unknown>);
  }

  async findSessionByRefreshHash(refreshTokenHash: string): Promise<AuthSessionRow | null> {
    const r = await this.one<Record<string, unknown>>(
      "SELECT id, user_id, device_id, refresh_token_hash, expires_at, revoked, created_at FROM sessions WHERE refresh_token_hash = $1 LIMIT 1",
      [refreshTokenHash],
    );
    return r ? rowToSession(r) : null;
  }

  async findSessionById(id: string): Promise<AuthSessionRow | null> {
    const r = await this.one<Record<string, unknown>>(
      "SELECT id, user_id, device_id, refresh_token_hash, expires_at, revoked, created_at FROM sessions WHERE id = $1",
      [id],
    );
    return r ? rowToSession(r) : null;
  }

  async listSessionsByUser(userId: string): Promise<AuthSessionRow[]> {
    const res = await this.pool.query(
      "SELECT id, user_id, device_id, refresh_token_hash, expires_at, revoked, created_at FROM sessions WHERE user_id = $1 ORDER BY created_at DESC",
      [userId],
    );
    return (res.rows as Record<string, unknown>[]).map(rowToSession);
  }

  async rotateSession(id: string, expectedHash: string, refreshTokenHash: string, expiresAt: string): Promise<boolean> {
    // One atomic statement. A read-then-write rotation let two requests holding
    // the same stolen token both succeed and mint different valid pairs.
    const res = await this.pool.query(
      "UPDATE sessions SET refresh_token_hash = $1, expires_at = $2 WHERE id = $3 AND refresh_token_hash = $4 AND revoked = false",
      [refreshTokenHash, expiresAt, id, expectedHash],
    );
    return res.rowCount === 1;
  }

  async revokeSession(id: string): Promise<void> {
    await this.pool.query("UPDATE sessions SET revoked = true WHERE id = $1", [id]);
  }

  async revokeAllSessions(userId: string): Promise<void> {
    await this.pool.query("UPDATE sessions SET revoked = true WHERE user_id = $1", [userId]);
  }

  async createPasswordReset(input: { id: string; userId: string; otpHash: string; expiresAt: string }): Promise<PasswordResetRow> {
    const res = await this.pool.query(
      `INSERT INTO password_resets (id, user_id, otp_hash, attempts, expires_at, used, created_at)
       VALUES ($1,$2,$3,0,$4,false,now()) RETURNING id, user_id, otp_hash, attempts, expires_at, used, created_at`,
      [input.id, input.userId, input.otpHash, input.expiresAt],
    );
    const r = res.rows[0] as Record<string, unknown>;
    return {
      id: String(r.id),
      userId: String(r.user_id),
      otpHash: String(r.otp_hash),
      attempts: Number(r.attempts),
      expiresAt: new Date(r.expires_at as string).toISOString(),
      used: Boolean(r.used),
      createdAt: new Date(r.created_at as string).toISOString(),
    };
  }

  async listOpenResetsByUser(userId: string): Promise<PasswordResetRow[]> {
    const res = await this.pool.query(
      "SELECT id, user_id, otp_hash, attempts, expires_at, used, created_at FROM password_resets WHERE user_id = $1 AND used = false ORDER BY created_at DESC",
      [userId],
    );
    return (res.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      otpHash: String(r.otp_hash),
      attempts: Number(r.attempts),
      expiresAt: new Date(r.expires_at as string).toISOString(),
      used: Boolean(r.used),
      createdAt: new Date(r.created_at as string).toISOString(),
    }));
  }

  async markResetUsed(id: string): Promise<void> {
    await this.pool.query("UPDATE password_resets SET used = true WHERE id = $1", [id]);
  }

  /**
   * Increment the OTP attempt counter and return its new value.
   *
   * The previous signature took an absolute value -- `attempts` -- and the caller
   * passed `reset.attempts + 1`, computed from a row read moments earlier. That is
   * a read-modify-write, so two concurrent wrong-OTP requests both read 2 and both
   * wrote 3: the counter advanced by one for two attempts. The lockout at
   * RESET_OTP_MAX_ATTEMPTS is the brute-force guard for a six-digit code, and
   * sending attempts in parallel defeated it -- 1,000 concurrent requests moved
   * the counter by about 1 instead of 1,000.
   *
   * The increment is now done by the database in the same statement, which is the
   * only thing that can make it correct under concurrency. No `attempts` argument,
   * so a caller cannot reintroduce the race by passing a stale figure.
   */
  async incrementResetAttempts(id: string): Promise<number> {
    const res = await this.pool.query<{ attempts: number }>(
      "UPDATE password_resets SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts",
      [id],
    );
    return res.rows[0]?.attempts ?? 0;
  }

  async claimResetAttempt(id: string, max: number): Promise<number | null> {
    // the `attempts < $2` predicate is the whole point: the increment and the limit
    // test are one statement, so a request that would exceed the budget updates zero
    // rows instead of racing past the gate
    const res = await this.pool.query<{ attempts: number }>(
      "UPDATE password_resets SET attempts = attempts + 1 WHERE id = $1 AND used = false AND attempts < $2 RETURNING attempts",
      [id, max],
    );
    return res.rows[0]?.attempts ?? null;
  }

  /** True when the reset has burned through its attempts and must not be tried again. */
  async isResetLockedOut(id: string, max: number): Promise<boolean> {
    const res = await this.pool.query<{ locked: boolean }>(
      "SELECT attempts >= $2 AS locked FROM password_resets WHERE id = $1",
      [id, max],
    );
    return res.rows[0]?.locked === true;
  }
}