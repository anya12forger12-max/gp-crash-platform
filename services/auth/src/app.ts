import { checkRateLimit, registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import { createHash } from "node:crypto";
import {
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  ERROR_CODES,
  loginBodySchema,
  refreshBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  type UserPublic,
  type TokenPair,
  type AuthSessionInfo,
  serviceTokenOk,
  safeEqual,
} from "@gp/shared-types";
import type { InternalEventType } from "@gp/shared-types";
import { EventBus } from "@gp/event-bus";
import type { AuthEnv } from "./env.js";
import type { AuthRepository, AuthUserRow, AuthSessionRow } from "./repo.js";
import { newUuid, hashPassword, verifyPassword, generateOtp, hashOtp } from "./crypto.js";
import {
  hashRefreshToken,
  mintRefreshTokenPair,
  refreshTokenMatches,
  verifyRefreshToken,
} from "./tokens.js";
import {
  generateTOTPSecret,
  verifyTOTP,
  totpURL,
} from "./totp.js";

const RESET_OTP_MAX_ATTEMPTS = 5;
const RESET_OTP_TTL_MS = 10 * 60 * 1000;
/**
 * TOTP is only six digits, so the generic per-service budget (120/min) is far
 * too generous for the MFA code endpoints. Keep a tight per-user budget here;
 * verify and disable use separate labels so one does not consume the other's.
 */
const MFA_RATE_LIMIT_MAX_REQUESTS = 5;
const MFA_RATE_LIMIT_WINDOW_MS = 60_000;

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
export type OtpSender = (userId: string, code: string) => Promise<void>;

export interface AuthBuildOptions {
  env: AuthEnv;
  repo: AuthRepository;
  redis: Redis;
  /** Event publisher. Defaults to a real EventBus over env.REDIS_URL. */
  publish?: PublishEvent;
  /** OTP delivery adapter (console/mock for local per 05_SERVICE_LOGIC.md). */
  sendOtp?: OtpSender;
}

function toUserPublic(row: AuthUserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    phone: row.phone,
    status: row.status,
    role: row.role,
    language: row.language,
    theme: row.theme,
    avatarUrl: row.avatarUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSessionInfo(row: AuthSessionRow): AuthSessionInfo {
  return {
    id: row.id,
    deviceId: row.deviceId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    current: false,
  };
}

export async function buildAuthService(opts: AuthBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis, sendOtp } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app as any);

  /**
   * Security: never log the OTP value. The default adapter emits only an audit
   * signal; transport delivery is injected via `sendOtp` and must not echo the
   * code into logs.
   */
  const otpSend: OtpSender = sendOtp ?? (async (userId, _code) => {
    app.log.info({ event: "auth_otp_sent", userId }, "auth otp sent");
  });
  const sessionKey = (sid: string): string => `session:${sid}`;
  /** Written before a revocation so a concurrent refresh cannot resurrect the liveness key. */
  const revokedKey = (sid: string): string => `session:revoked:${sid}`;

  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "auth" });
  });

  const deny = (
    req: { headers: Record<string, unknown>; id?: string | number },
    reply: FastifyReply,
    status: number,
    code: string,
    message: string,
    details?: string,
  ): FastifyReply => {
    // Match the shared error envelope: a correlation id the operator can find,
    // and `details` as an array. An empty request id made every 4xx from this
    // service untraceable, and a string `details` broke clients parsing the
    // documented shape.
    const err: { code: string; message: string; details?: string[] } = { code, message };
    if (details) err.details = [details];
    const headerId = req.headers["x-request-id"];
    const requestId = typeof headerId === "string" && headerId ? headerId : String(req.id ?? "");
    return reply.code(status).send({ request_id: requestId, error: err });
  };

  /**
   * Per-user budget for code submission endpoints, using the shared Redis
   * checkRateLimit pattern. Returns false after sending the 429 response.
   */
  const mfaRateLimitOk = async (
    req: { ip: string; headers: Record<string, unknown> },
    reply: FastifyReply,
    userId: string,
    label: string,
  ): Promise<boolean> => {
    const decision = await checkRateLimit(
      redis, userId, req.ip, MFA_RATE_LIMIT_MAX_REQUESTS, MFA_RATE_LIMIT_WINDOW_MS, label,
    );
    if (decision.allowed) return true;
    reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
    deny(req, reply, 429, ERROR_CODES.RATE_LIMITED, "too many MFA attempts");
    return false;
  };

  const publicSend = (req: { headers: Record<string, unknown> }, data: Record<string, unknown>): Record<string, unknown> => ({
    request_id: String(req.headers["x-request-id"] ?? ""),
    success: true,
    data,
  });

  const headerString = (headers: Record<string, unknown>, name: string): string | null => {
    const v = headers[name];
    return typeof v === "string" && v.length > 0 ? v : null;
  };

  /** Authenticated caller: the gateway injects X-User-Id / X-Device-Id after JWT validation. */
  const authedUser = async (req: { headers: Record<string, unknown> }): Promise<{ user: AuthUserRow; deviceId: string | null } | null> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) return null;
    const user = await repo.findById(userId);
    // The gateway already checks the live-session marker, but a direct caller
    // of an internal service must not inherit a suspended/dormant identity
    // just because it can forge the injected header.
    if (!user || user.status !== "active") return null;
    return { user, deviceId: headerString(req.headers, "x-device-id") };
  };

  const issueTokens = async (
    user: AuthUserRow,
    deviceString: string | null,
    ip: string | null,
    appVersion: string | null,
  ): Promise<{ tokens: TokenPair; sessionId: string; deviceRowId: string | null }> => {
    const nowMs = Date.now();
    const pair = mintRefreshTokenPair(
      env.JWT_ACCESS_SECRET,
      env.JWT_REFRESH_SECRET,
      user.id,
      deviceString,
      user.role,
      env.REFRESH_TOKEN_TTL_MS,
      env.ACCESS_TOKEN_TTL_MS,
    );
    let deviceRowId: string | null = null;
    if (deviceString !== null) {
      const device = await repo.upsertDevice({
        userId: user.id,
        deviceId: deviceString,
        appVersion: appVersion ?? "",
        ipAddress: ip,
      });
      deviceRowId = device.id;
    }
    await repo.createSession({
      id: pair.sessionId,
      userId: user.id,
      deviceId: deviceRowId,
      refreshTokenHash: hashRefreshToken(pair.refreshToken),
      expiresAt: new Date(nowMs + env.REFRESH_TOKEN_TTL_MS).toISOString(),
    });
    await redis.set(sessionKey(pair.sessionId), user.id, "PX", env.REDIS_SESSION_TTL_MS);
    return {
      tokens: { accessToken: pair.accessToken, refreshToken: pair.refreshToken },
      sessionId: pair.sessionId,
      deviceRowId,
    };
  };

  const revokeAllUserSessions = async (userId: string): Promise<void> => {
    const sessions = await repo.listSessionsByUser(userId);
    // Tombstones go in first. A refresh racing this revocation re-adds the
    // liveness key, but then reads the tombstone and removes it again.
    for (const s of sessions) {
      await redis.set(revokedKey(s.id), "1", "PX", env.REFRESH_TOKEN_TTL_MS);
    }
    await repo.revokeAllSessions(userId);
    for (const s of sessions) await redis.del(sessionKey(s.id));
  };

  /** Password reset and account closure must not leave a second factor behind. */
  const clearMfa = async (userId: string): Promise<void> => {
    await redis.del(
      `mfa:enabled:${userId}`,
      `mfa:secret:${userId}`,
      `mfa:pending:${userId}`,
    );
  };

  // ---------- Public: register ----------
  app.post("/v1/auth/register", async (req, reply) => {
    const parsed = registerBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid register payload");
    }
    const body = parsed.data;

    if (await repo.usernameExists(body.username)) {
      return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "username already taken");
    }
    if (body.email && (await repo.emailExists(body.email))) {
      return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "email already in use");
    }
    if (body.phone && (await repo.phoneExists(body.phone))) {
      return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "phone already in use");
    }

    const user = await repo.createUser({
      id: newUuid(),
      username: body.username,
      email: body.email ?? null,
      phone: body.phone ?? null,
      passwordHash: await hashPassword(body.password),
      language: "en",
      theme: "dark",
    });

    const issued = await issueTokens(user, body.deviceId, req.ip, body.appVersion);

    await publish("user.registered", {
      userId: user.id,
      username: user.username,
      referralCode: body.referralCode,
      deviceId: body.deviceId,
    });

    return reply.code(201).send(
      publicSend(req, { user: toUserPublic(user), tokens: issued.tokens }),
    );
  });

  // ---------- Public: login ----------
  app.post("/v1/auth/login", async (req, reply) => {
    const parsed = loginBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid login payload");
    }
    const body = parsed.data;
    const user = await repo.findByLogin(body.login);
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      return deny(req, reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "wrong login or password");
    }
    if (user.status === "deleted") {
      return deny(req, reply, 403, ERROR_CODES.ACCOUNT_SUSPENDED, "account is closed");
    }
    // dormant accounts are re-activated on a successful login
    if (user.status === "dormant") {
      await repo.updateStatus(user.id, "active");
      await repo.updateLastActivity(user.id);
      user.status = "active";
    }
    if (user.status !== "active") {
      return deny(req, reply, 403, ERROR_CODES.ACCOUNT_SUSPENDED, "account is suspended");
    }

    // MFA is enforced at login: a correct password alone must never issue tokens
    // for an MFA-enabled account. Fail closed if the flag exists but the secret
    // was lost, so a broken Redis state cannot silently bypass MFA.
    if (await redis.get(`mfa:enabled:${user.id}`) === "1") {
      const secret = await redis.get(`mfa:secret:${user.id}`);
      if (!body.code || !secret || !verifyTOTP(secret, body.code)) {
        return deny(req, reply, 403, ERROR_CODES.MFA_REQUIRED, "valid MFA code required");
      }
    }

    // track activity
    await repo.updateLastActivity(user.id);
    const issued = await issueTokens(user, body.deviceId, req.ip, body.appVersion);

    await publish("user.login", { userId: user.id, deviceId: body.deviceId, ip: req.ip });

    return reply.code(200).send(
      publicSend(req, { user: toUserPublic(user), tokens: issued.tokens, sessionId: issued.sessionId }),
    );
  });

  // ---------- Public: refresh (hash lookup + rotation) ----------
  app.post("/v1/auth/refresh", async (req, reply) => {
    const parsed = refreshBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid refresh payload");
    }
    const result = verifyRefreshToken(env.JWT_REFRESH_SECRET, parsed.data.refreshToken);
    if (!result.ok) {
      return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid refresh token");
    }
    const presentedHash = hashRefreshToken(parsed.data.refreshToken);
    const session = await repo.findSessionByRefreshHash(presentedHash);
    if (!session || session.revoked || new Date(session.expiresAt).getTime() < Date.now()) {
      // No hash match can mean the token was already rotated away. When the
      // family claim still maps to a live session whose current hash is
      // different, this is a replay of a consumed token: assume theft and kill
      // the whole family (including the newer token handed to the attacker).
      if (result.familyId) {
        const family = await repo.findSessionById(result.familyId);
        const previousHash = await redis.get(`family:${result.familyId}:previous`);
        if (
          family && !family.revoked && previousHash &&
          previousHash !== family.refreshTokenHash &&
          refreshTokenMatches(parsed.data.refreshToken, previousHash)
        ) {
          await redis.set(revokedKey(result.familyId), "1", "PX", env.REFRESH_TOKEN_TTL_MS);
          await repo.revokeSession(result.familyId);
          await redis.del(sessionKey(result.familyId));
          await redis.del(`family:${result.familyId}:previous`);
          return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "refresh token reuse detected; session family revoked");
        }
      }
      return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "refresh token revoked or expired");
    }
    const user = await repo.findById(session.userId);
    if (!user || user.status !== "active") {
      return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "session user unavailable");
    }

    const nowMs = Date.now();
    const pair = mintRefreshTokenPair(
      env.JWT_ACCESS_SECRET,
      env.JWT_REFRESH_SECRET,
      user.id,
      // Keep the device across rotation. Minting with null here meant every
      // refresh erased the device id, so the new access token carried no device,
      // `/v1/auth/sessions` stopped marking the current one, and device-based
      // risk clustering lost the attribution.
      result.deviceId,
      user.role,
      env.REFRESH_TOKEN_TTL_MS,
      env.ACCESS_TOKEN_TTL_MS,
      session.id,
    );
    const rotated = await repo.rotateSessionIfActive(
      session.id,
      hashRefreshToken(pair.refreshToken),
      new Date(nowMs + env.REFRESH_TOKEN_TTL_MS).toISOString(),
    );
    if (!rotated) {
      // A suspension or logout committed while this request was in flight.
      // No token pair leaves the service and no liveness key is restored.
      return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "session no longer active");
    }
    // Remember the hash just rotated away so a replay of that exact token is
    // recognised as reuse instead of an ordinary "unknown token" 401.
    await redis.set(`family:${session.id}:previous`, presentedHash, "PX", env.REFRESH_TOKEN_TTL_MS);
    // same session id stays authoritative for revoke-all; refresh its Redis TTL
    await redis.set(sessionKey(session.id), user.id, "PX", env.REDIS_SESSION_TTL_MS);
    // If a revocation landed after the conditional rotate, it may not have
    // deleted the key we just wrote. The tombstone it set first is the tiebreak.
    if (await redis.get(revokedKey(session.id))) {
      await redis.del(sessionKey(session.id));
      return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "session revoked");
    }

    return reply.code(200).send(
      publicSend(req, { user: toUserPublic(user), tokens: { accessToken: pair.accessToken, refreshToken: pair.refreshToken }, sessionId: session.id }),
    );
  });

  // ---------- Authenticated: logout / logout-all / me / sessions ----------
  app.post("/v1/auth/logout", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const sid = headerString(req.headers, "x-session-id");
    if (sid) {
      const session = await repo.findSessionById(sid);
      if (session && session.userId === auth.user.id) {
        await redis.set(revokedKey(sid), "1", "PX", env.REFRESH_TOKEN_TTL_MS);
        await repo.revokeSession(sid);
        await redis.del(sessionKey(sid));
      }
    } else {
      await revokeAllUserSessions(auth.user.id);
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.post("/v1/auth/logout-all", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    await revokeAllUserSessions(auth.user.id);
    await publish("session.revoked", { userId: auth.user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.get("/v1/auth/me", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    return reply.code(200).send(publicSend(req, { user: toUserPublic(auth.user) }));
  });

  app.get("/v1/auth/sessions", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const sessions = await repo.listSessionsByUser(auth.user.id);
    let currentDeviceRowId: string | null = null;
    if (auth.deviceId) {
      const dev = await repo.findDeviceByKey(auth.user.id, auth.deviceId);
      currentDeviceRowId = dev?.id ?? null;
    }
    const infos: AuthSessionInfo[] = await Promise.all(
      sessions.map(async (s) => {
        const live = await redis.get(sessionKey(s.id));
        const info = toSessionInfo(s);
        info.current = live !== null && currentDeviceRowId !== null && s.deviceId === currentDeviceRowId;
        return info;
      }),
    );
    return reply.code(200).send(publicSend(req, { sessions: infos }));
  });

  // ---------- Authenticated: password change ----------
  app.post("/v1/auth/password/change", async (req, reply) => {
    const parsed = changePasswordBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (!(await verifyPassword(parsed.data.currentPassword, auth.user.passwordHash))) {
      return deny(req, reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "current password is wrong");
    }
    await repo.updatePassword(auth.user.id, await hashPassword(parsed.data.newPassword));
    // A password change invalidates every session the old secret authorized,
    // including this one. Without the revocation, a stolen session (or another
    // device the user forgot about) kept working after the password changed.
    await revokeAllUserSessions(auth.user.id);
    await publish("session.revoked", { userId: auth.user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // ---------- Public: password forgot/reset ----------
  app.post("/v1/auth/password/forgot", async (req, reply) => {
    const parsed = forgotPasswordBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    // Hash the login in the cooldown key: it is an email/phone number and does
    // not belong in plaintext in Redis. Claim the cooldown for *every* login,
    // including unknown ones, so probing accounts cannot skip the limit.
    const loginKey = createHash("sha256").update(parsed.data.login.toLowerCase()).digest("hex");
    const cooldownKey = `otp:ratelimit:${loginKey}`;
    if (await redis.get(cooldownKey)) {
      return reply.code(200).send(publicSend(req, { ok: true }));
    }
    await redis.set(cooldownKey, "1", "PX", 60_000);
    const user = await repo.findByLogin(parsed.data.login);
    if (user) {
      const otp = generateOtp();
      await repo.createPasswordReset({
        id: newUuid(),
        userId: user.id,
        otpHash: hashOtp(otp, env.OTP_HASH_KEY),
        expiresAt: new Date(Date.now() + RESET_OTP_TTL_MS).toISOString(),
      });
      await otpSend(user.id, otp);
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.post("/v1/auth/password/reset", async (req, reply) => {
    const parsed = resetPasswordBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const user = await repo.findByLogin(parsed.data.login);
    if (!user) {
      // Same status, code and message as "no pending reset": telling the caller
      // that the account does not exist turns this route into a user enumerator.
      return deny(req, reply, 422, ERROR_CODES.INVALID_OTP, "OTP expired or not requested");
    }
    const resets = await repo.listOpenResetsByUser(user.id);
    const reset = resets[0];
    if (!reset || reset.used || new Date(reset.expiresAt).getTime() < Date.now()) {
      return deny(req, reply, 422, ERROR_CODES.INVALID_OTP, "OTP expired or not requested");
    }
    /**
     * Claim an attempt against the budget *before* evaluating the code, atomically.
     *
     * The previous order was: read the row, refuse if `attempts >= max`, compare, and
     * increment on mismatch. The increment was atomic, but the *limit* was not -- every
     * concurrent request read the same pre-burst value, so all of them passed the gate
     * before any of them was counted. An attacker choosing to guess in parallel got
     * many more than `RESET_OTP_MAX_ATTEMPTS` evaluations of a six-digit code.
     *
     * Claiming first makes the row lock serialise the budget, so the code is evaluated
     * at most `max` times for one reset, and a successful reset simply consumes its
     * final attempt.
     */
    const attempt = await repo.claimResetAttempt(reset.id, RESET_OTP_MAX_ATTEMPTS);
    if (attempt === null) {
      return deny(req, reply, 422, ERROR_CODES.INVALID_OTP, "too many attempts");
    }
    if (!safeEqual(reset.otpHash, hashOtp(parsed.data.otp, env.OTP_HASH_KEY))) {
      return deny(req, reply, 422, ERROR_CODES.INVALID_OTP, "wrong OTP");
    }
    await repo.markResetUsed(reset.id);
    await repo.updatePassword(user.id, await hashPassword(parsed.data.newPassword));
    await revokeAllUserSessions(user.id);
    // Recovery proved control of the email/phone factor, not of the TOTP device.
    // Leaving the old secret enabled would keep a lost/stolen second factor
    // attached to a freshly recovered account (and let whoever set it keep
    // gating the owner's logins). Force a fresh enrollment after recovery.
    await clearMfa(user.id);
    await publish("session.revoked", { userId: user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // ---------- User profile ----------
  app.get("/v1/user/profile", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    return reply.code(200).send(publicSend(req, { profile: toUserPublic(auth.user) }));
  });

  app.patch("/v1/user/profile", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { username?: string; avatarUrl?: string | null };
    if (body.username !== undefined) {
      if (typeof body.username !== "string" || !/^[a-zA-Z0-9_]{3,20}$/.test(body.username)) {
        return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid username");
      }
      if (body.username !== auth.user.username && (await repo.usernameExists(body.username))) {
        return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "username already taken");
      }
    }
    const updated = await repo.updateProfile(auth.user.id, body);
    return reply.code(200).send(publicSend(req, { profile: updated ? toUserPublic(updated) : null }));
  });

  app.patch("/v1/user/settings", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { language?: string; theme?: string };
    const updated = await repo.updateSettings(auth.user.id, body);
    return reply.code(200).send(publicSend(req, { user: updated ? toUserPublic(updated) : null }));
  });

  // ---------- Internal (service token) ----------
  const internalAuth = (req: { headers: Record<string, unknown> }): boolean => {
    return serviceTokenOk(req.headers, env.SERVICE_TOKEN);
  };

  app.get("/internal/users/:id", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(req, reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    return reply.code(200).send(publicSend(req, { user: toUserPublic(user) }));
  });

  app.get("/internal/users/:id/devices", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(req, reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    const devices = await repo.listDevicesForUser(id);
    return reply.code(200).send(publicSend(req, { devices }));
  });

  app.patch("/internal/users/:id/status", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: string };
    if (body.status !== "active" && body.status !== "suspended") {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be active or suspended");
    }
    await repo.updateStatus(id, body.status);
    if (body.status === "suspended") {
      await revokeAllUserSessions(id);
      await publish("session.revoked", { userId: id });
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.get("/internal/devices/:deviceId/users", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { deviceId } = req.params as { deviceId: string };
    const userIds = await repo.findUsersForDevice(deviceId);
    return reply.code(200).send(publicSend(req, { userIds }));
  });

  // Used by the admin-risk service (POST /v1/admin/users/:id/logout-all →
  // Auth internal): revoke every active session of a user, publish
  // session.revoked, and drop the Redis liveness keys.
  app.post("/internal/users/:id/logout-all", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(req, reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    await revokeAllUserSessions(id);
    await publish("session.revoked", { userId: id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // Dormancy: mark inactive accounts as dormant. Threshold in days.
  app.post("/internal/dormancy/run", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const body = (req.body ?? {}) as { thresholdDays?: number };
    const days = typeof body.thresholdDays === "number" && body.thresholdDays > 0 ? body.thresholdDays : 90;
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const inactive = await repo.listInactiveSince(cutoff);
    for (const u of inactive) {
      await repo.updateStatus(u.id, "dormant");
      await revokeAllUserSessions(u.id);
      await publish("session.revoked", { userId: u.id });
    }
    return reply.code(200).send(publicSend(req, { markedDormant: inactive.length }));
  });

  // GDPR right-to-erasure: internal cascade endpoint. Other services call this
  // to remove a user's identity data; auth owns the canonical user record.
  app.delete("/internal/users/:id", async (req, reply) => {
    if (!internalAuth(req)) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(req, reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    await revokeAllUserSessions(id);
    await clearMfa(id);
    await repo.deleteUser(id);
    await publish("session.revoked", { userId: id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // Player-facing account closure. Requires an authenticated session; revokes
  // all sessions and erases identity data. Financial ledger rows are retained
  // (anonymised user_id) for audit/compliance.
  app.delete("/v1/auth/account", async (req, reply) => {
    const authed = await authedUser(req);
    if (!authed) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "not authenticated");
    const userId = authed.user.id;
    await revokeAllUserSessions(userId);
    await clearMfa(userId);
    await repo.deleteUser(userId);
    await publish("session.revoked", { userId });
    return reply.code(200).send({ success: true, message: "Account closed and data erased" });
  });

  // ---------- MFA / TOTP ----------
  const MFA_TTL_MS = 10 * 60 * 1000; // pending enrollment window

  app.get("/v1/auth/mfa/status", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const enabled = await redis.get(`mfa:enabled:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: enabled === "1" }));
  });

  app.post("/v1/auth/mfa/enroll", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (!(await mfaRateLimitOk(req, reply, auth.user.id, "mfa-stepup"))) return reply;
    const existing = await redis.get(`mfa:enabled:${auth.user.id}`);
    if (existing === "1") {
      return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "MFA already enabled");
    }
    /**
     * Step-up: a stolen session alone must not be able to attach a new TOTP
     * secret (locking the owner out, or binding the attacker's authenticator).
     * Re-entering the password proves the caller is the account owner before
     * any secret is generated.
     */
    const body = (req.body ?? {}) as { password?: string };
    if (!body.password || !(await verifyPassword(body.password, auth.user.passwordHash))) {
      return deny(req, reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "password confirmation required");
    }
    const secret = generateTOTPSecret();
    await redis.set(`mfa:pending:${auth.user.id}`, secret, "PX", MFA_TTL_MS);
    return reply.code(200).send(publicSend(req, {
      secret,
      qrUrl: totpURL(secret, auth.user.username ?? auth.user.id),
    }));
  });

  app.post("/v1/auth/mfa/verify", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (!(await mfaRateLimitOk(req, reply, auth.user.id, "mfa-verify"))) return reply;
    const body = (req.body ?? {}) as { code?: string };
    if (!body.code || !/^\d{6}$/.test(body.code)) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "6-digit code required");
    }
    const secret = await redis.get(`mfa:pending:${auth.user.id}`);
    if (!secret) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "no pending enrollment; call /v1/auth/mfa/enroll first");
    }
    if (!verifyTOTP(secret, body.code)) {
      return deny(req, reply, 422, ERROR_CODES.INVALID_OTP, "invalid verification code");
    }
    await redis.set(`mfa:enabled:${auth.user.id}`, "1");
    await redis.set(`mfa:secret:${auth.user.id}`, secret);
    await redis.del(`mfa:pending:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: true }));
  });

  app.post("/v1/auth/mfa/disable", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(req, reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (!(await mfaRateLimitOk(req, reply, auth.user.id, "mfa-disable"))) return reply;
    const body = (req.body ?? {}) as { code?: string };
    const enabled = await redis.get(`mfa:enabled:${auth.user.id}`);
    if (enabled !== "1") {
      return deny(req, reply, 409, ERROR_CODES.DUPLICATE, "MFA not enabled");
    }
    // A session that can disable MFA without proving possession of the current
    // TOTP secret (e.g. a hijacked session) would silently remove the second
    // factor, so the code is mandatory here exactly as it is on enrollment.
    if (!body.code || !/^\d{6}$/.test(body.code)) {
      return deny(req, reply, 400, ERROR_CODES.VALIDATION_ERROR, "6-digit code required");
    }
    const secret = await redis.get(`mfa:secret:${auth.user.id}`);
    if (!secret || !verifyTOTP(secret, body.code)) {
      return deny(req, reply, 403, ERROR_CODES.INVALID_OTP, "invalid verification code");
    }
    await redis.del(`mfa:enabled:${auth.user.id}`);
    await redis.del(`mfa:secret:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: false }));
  });

  return app;
}
