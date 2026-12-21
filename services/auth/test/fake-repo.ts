import type { AuthRepository, AuthUserRow, AuthDeviceRow, AuthSessionRow, PasswordResetRow, UserStatus } from "../src/repo.js";
import type { AcceptedDocuments } from "@gp/shared-types";
import { canonicalEmail, canonicalPhone, canonicalUsername, loginCandidates, loginPriority, userHasIdentifier } from "../src/identity.js";
import { newUuid } from "../src/crypto.js";

const now = () => new Date().toISOString();

export class FakeAuthRepository implements AuthRepository {
  users: AuthUserRow[] = [];
  devices: AuthDeviceRow[] = [];
  sessions: AuthSessionRow[] = [];
  resets: PasswordResetRow[] = [];
  consents: Array<AcceptedDocuments & { userId: string; acceptedAt: string }> = [];

  async findByLogin(login: string): Promise<AuthUserRow | null> {
    const candidates = loginCandidates(login);
    // Mirror the SQL contract: username > email > phone, then oldest first.
    return (
      this.users
        .filter((u) => {
          // `userHasIdentifier` expects an already-canonical identifier, so test
          // each candidate separately instead of canonicalising the raw login
          // into one form (the real query does the same three-way comparison).
          return (
            (u.username !== null && u.username === candidates.username) ||
            (u.email !== null && canonicalEmail(u.email) === candidates.email) ||
            (u.phone !== null && canonicalPhone(u.phone) === candidates.phone)
          );
        })
        .sort((a, b) => loginPriority(a, candidates) - loginPriority(b, candidates))[0] ?? null
    );
  }

  async findById(id: string): Promise<AuthUserRow | null> {
    return this.users.find((u) => u.id === id) ?? null;
  }

  async createUser(input: { id: string; username: string; email: string | null; phone: string | null; passwordHash: string; language: string; theme: string }): Promise<AuthUserRow> {
    const row: AuthUserRow = {
      id: input.id,
      username: canonicalUsername(input.username),
      email: input.email === null ? null : canonicalEmail(input.email),
      phone: input.phone === null ? null : canonicalPhone(input.phone),
      passwordHash: input.passwordHash,
      status: "active",
      role: "player",
      language: input.language,
      theme: input.theme,
      avatarUrl: null,
      lastActivityAt: now(),
      dormantAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.users.push(row);
    return row;
  }

  async createUserIfUnused(input: { id: string; username: string; email: string | null; phone: string | null; passwordHash: string; language: string; theme: string }): Promise<AuthUserRow | null> {
    const username = canonicalUsername(input.username);
    const email = input.email === null ? null : canonicalEmail(input.email);
    const phone = input.phone === null ? null : canonicalPhone(input.phone);
    if (this.users.some((u) =>
      u.username === username ||
      (u.email !== null && canonicalEmail(u.email) === email) ||
      (u.phone !== null && canonicalPhone(u.phone) === phone),
    )) return null;
    return this.createUser(input);
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    const u = this.users.find((x) => x.id === userId);
    if (u) { u.passwordHash = passwordHash; u.updatedAt = now(); }
  }

  async updateProfile(userId: string, patch: { username?: string; avatarUrl?: string | null }): Promise<AuthUserRow | null> {
    const u = this.users.find((x) => x.id === userId);
    if (!u) return null;
    if (patch.username !== undefined) u.username = patch.username;
    if (patch.avatarUrl !== undefined) u.avatarUrl = patch.avatarUrl;
    u.updatedAt = now();
    return u;
  }

  async updateSettings(userId: string, patch: { language?: string; theme?: string }): Promise<AuthUserRow | null> {
    const u = this.users.find((x) => x.id === userId);
    if (!u) return null;
    if (patch.language !== undefined) u.language = patch.language;
    if (patch.theme !== undefined) u.theme = patch.theme;
    u.updatedAt = now();
    return u;
  }

  async updateStatus(userId: string, status: UserStatus): Promise<void> {
    const u = this.users.find((x) => x.id === userId);
    if (u) { u.status = status; u.updatedAt = now(); }
  }

  async updateLastActivity(userId: string): Promise<void> {
    const u = this.users.find((x) => x.id === userId);
    if (u) { u.lastActivityAt = now(); u.updatedAt = now(); }
  }

  async listInactiveSince(since: string): Promise<AuthUserRow[]> {
    const cutoff = new Date(since).getTime();
    return this.users.filter((u) => u.status === "active" && new Date(u.lastActivityAt).getTime() < cutoff);
  }

  async deleteUser(userId: string): Promise<void> {
    this.users = this.users.filter((u) => u.id !== userId);
    this.sessions = this.sessions.filter((s) => s.userId !== userId);
    this.devices = this.devices.filter((d) => d.userId !== userId);
  }

  /** Mirrors the SQL: any supplied identifier may not match ANY column of an existing account. */
  private identifierExists(canonical: string): Promise<boolean> {
    return Promise.resolve(this.users.some((u) => userHasIdentifier(u, canonical)));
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

  async recordConsent(input: { userId: string; termsVersion: string; privacyVersion: string }): Promise<void> {
    this.consents.push({
      userId: input.userId,
      termsVersion: input.termsVersion,
      privacyPolicyVersion: input.privacyVersion,
      acceptedAt: now(),
    });
  }

  async latestConsent(userId: string): Promise<AcceptedDocuments | null> {
    const row = this.consents.filter((c) => c.userId === userId).at(-1);
    return row ? { termsVersion: row.termsVersion, privacyPolicyVersion: row.privacyPolicyVersion } : null;
  }

  async upsertDevice(input: { userId: string; deviceId: string; appVersion: string; ipAddress: string | null }): Promise<AuthDeviceRow> {
    const existing = this.devices.find((d) => d.userId === input.userId && d.deviceId === input.deviceId);
    if (existing) {
      existing.appVersion = input.appVersion;
      existing.ipAddress = input.ipAddress;
      existing.lastSeenAt = now();
      return existing;
    }
    const row: AuthDeviceRow = {
      id: newUuid(),
      userId: input.userId,
      deviceId: input.deviceId,
      appVersion: input.appVersion,
      ipAddress: input.ipAddress,
      lastSeenAt: now(),
      createdAt: now(),
    };
    this.devices.push(row);
    return row;
  }

  async findDeviceByKey(userId: string, deviceId: string): Promise<AuthDeviceRow | null> {
    return this.devices.find((d) => d.userId === userId && d.deviceId === deviceId) ?? null;
  }

  async findUsersForDevice(deviceId: string): Promise<string[]> {
    return [...new Set(this.devices.filter((d) => d.deviceId === deviceId).map((d) => d.userId))];
  }

  async listDevicesForUser(userId: string): Promise<AuthDeviceRow[]> {
    return this.devices.filter((d) => d.userId === userId);
  }

  async createSession(input: { id: string; userId: string; deviceId: string | null; refreshTokenHash: string; expiresAt: string }): Promise<AuthSessionRow> {
    const row: AuthSessionRow = {
      id: input.id,
      userId: input.userId,
      deviceId: input.deviceId,
      refreshTokenHash: input.refreshTokenHash,
      expiresAt: input.expiresAt,
      revoked: false,
      createdAt: now(),
    };
    this.sessions.push(row);
    return row;
  }

  async findSessionByRefreshHash(refreshTokenHash: string): Promise<AuthSessionRow | null> {
    return this.sessions.find((s) => s.refreshTokenHash === refreshTokenHash) ?? null;
  }

  async findSessionById(id: string): Promise<AuthSessionRow | null> {
    return this.sessions.find((s) => s.id === id) ?? null;
  }

  async listSessionsByUser(userId: string): Promise<AuthSessionRow[]> {
    return this.sessions.filter((s) => s.userId === userId);
  }

  async rotateSession(id: string, expectedHash: string, refreshTokenHash: string, expiresAt: string): Promise<boolean> {
    const s = this.sessions.find((x) => x.id === id);
    if (!s || s.revoked || s.refreshTokenHash !== expectedHash) return false;
    s.refreshTokenHash = refreshTokenHash;
    s.expiresAt = expiresAt;
    return true;
  }

  async revokeSession(id: string): Promise<void> {
    const s = this.sessions.find((x) => x.id === id);
    if (s) s.revoked = true;
  }

  async revokeAllSessions(userId: string): Promise<void> {
    for (const s of this.sessions) if (s.userId === userId) s.revoked = true;
  }

  async createPasswordReset(input: { id: string; userId: string; otpHash: string; expiresAt: string }): Promise<PasswordResetRow> {
    const row: PasswordResetRow = {
      id: input.id,
      userId: input.userId,
      otpHash: input.otpHash,
      attempts: 0,
      expiresAt: input.expiresAt,
      used: false,
      createdAt: now(),
    };
    this.resets.push(row);
    return row;
  }

  async listOpenResetsByUser(userId: string): Promise<PasswordResetRow[]> {
    return this.resets.filter((r) => r.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markResetUsed(id: string): Promise<void> {
    const r = this.resets.find((x) => x.id === id);
    if (r) r.used = true;
  }

  /**
   * Increments in place, matching the real repository's atomic `attempts + 1`.
   *
   * The previous stand-in *set* an absolute value, exactly as the real code did,
   * so the fake agreed with the production bug and could not catch it. That is
   * the recurring lesson: a double written from the same mistaken premise is not
   * a check.
   */
  async incrementResetAttempts(id: string): Promise<number> {
    const r = this.resets.find((x) => x.id === id);
    if (r) r.attempts += 1;
    return r?.attempts ?? 0;
  }

  async claimResetAttempt(id: string, max: number): Promise<number | null> {
    const r = this.resets.find((x) => x.id === id);
    // mirrors the SQL: one statement, so a single-threaded fake cannot show a lost
    // update -- but it must still refuse past the budget, or route tests that use it
    // would assert behaviour the real repository does not have
    if (!r || r.used || r.attempts >= max) return null;
    r.attempts += 1;
    return r.attempts;
  }

  async isResetLockedOut(id: string, max: number): Promise<boolean> {
    const r = this.resets.find((x) => x.id === id);
    return r !== undefined && r.attempts >= max;
  }
}