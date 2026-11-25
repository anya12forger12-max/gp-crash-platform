import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Redis } from "ioredis";
import {
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  ERROR_CODES,
  loginBodySchema,
  refreshBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  verificationConfirmBodySchema,
  verificationResendBodySchema,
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
  verifyRefreshToken,
} from "./tokens.js";
import {
  generateTOTPSecret,
  verifyTOTP,
  totpURL,
} from "./totp.js";

const RESET_OTP_MAX_ATTEMPTS = 5;
const RESET_OTP_TTL_MS = 10 * 60 * 1000;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const VERIFICATION_RESEND_MAX = 5;
const VERIFICATION_RESEND_WINDOW_MS = 15 * 60 * 1000;

/**
 * The shared login contract predates login-time MFA. Extend it locally rather
 * than changing another package's schema: `totp` is optional at the type level
 * because accounts without MFA must keep working, and is *required* below as
 * soon as `mfa:enabled:<userId>` is set.
 */
const loginWithTotpBodySchema = loginBodySchema.extend({
  totp: z.string().regex(/^\d{6}$/).optional(),
});

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
export type OtpSender = (userId: string, code: string) => Promise<void>;
/** Injection point for the deployment's real email provider (never a fake send). */
export type VerificationSender = (userId: string, email: string, link: string) => Promise<void>;

export interface AuthBuildOptions {
  env: AuthEnv;
  repo: AuthRepository;
  redis: Redis;
  /** Event publisher. Defaults to a real EventBus over env.REDIS_URL. */
  publish?: PublishEvent;
  /** OTP delivery adapter (console/mock for local per 05_SERVICE_LOGIC.md). */
  sendOtp?: OtpSender;
  /** Verification delivery adapter. Without it the route reports 503, not success. */
  sendVerification?: VerificationSender;
}

function toUserPublic(row: AuthUserRow): UserPublic {
  return {
    id: row.id,
    fullName: row.fullName,
    emailVerifiedAt: row.emailVerifiedAt,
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
  const { env, repo, redis, sendOtp, sendVerification } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  // Use the same trusted-proxy policy as the gateway so device/login records
  // carry the player's canonical IP, never the gateway's internal address.
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, trustProxy: env.TRUSTED_PROXY_IPS });
  registerErrorHandler(app as any);

  /**
   * Security: never log the OTP value. The default adapter emits only an audit
   * signal; transport delivery is injected via `sendOtp` and must not echo the
   * code into logs.
   */
  const otpSend: OtpSender = sendOtp ?? (async (userId, _code) => {
    app.log.info({ event: "auth_otp_sent", userId }, "auth otp sent");
  });

  /**
   * Signed, single-purpose verification links. No verification row is stored:
   * the signature binds the user id, the exact address and an expiry, so an old
   * link cannot verify a different account or a changed address.
   */
  const verificationSecret = env.EMAIL_VERIFICATION_SECRET ?? env.OTP_HMAC_SECRET ?? "dev-only-verification-key";
  const signVerification = (payload: string): string =>
    createHmac("sha256", verificationSecret).update(payload).digest("base64url");
  const issueVerificationToken = (user: AuthUserRow): string => {
    const payload = Buffer.from(
      JSON.stringify({ sub: user.id, email: user.email, exp: Date.now() + VERIFICATION_TTL_MS }),
    ).toString("base64url");
    return `${payload}.${signVerification(payload)}`;
  };
  const readVerificationToken = (token: string): { sub: string; email: string; exp: number } | null => {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = signVerification(payload);
    const actualBytes = Buffer.from(signature);
    const expectedBytes = Buffer.from(expected);
    if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
      if (
        typeof claims.sub !== "string" ||
        typeof claims.email !== "string" ||
        typeof claims.exp !== "number" ||
        !Number.isFinite(claims.exp)
      ) return null;
      return { sub: claims.sub, email: claims.email, exp: claims.exp };
    } catch {
      return null;
    }
  };
  const verificationLink = (token: string): string => {
    const query = `token=${encodeURIComponent(token)}`;
    const base = env.EMAIL_VERIFICATION_BASE_URL?.replace(/\/$/, "");
    return base ? `${base}/verify?${query}` : `/verify?${query}`;
  };
  const verificationResendKey = (email: string): string => `verification:resend:${email.toLowerCase()}`;
  const claimVerificationResend = async (email: string): Promise<boolean> => {
    const key = verificationResendKey(email);
    const count = await redis.incr(key);
    if (count === 1) await redis.pexpire(key, VERIFICATION_RESEND_WINDOW_MS);
    return count <= VERIFICATION_RESEND_MAX;
  };

  const sessionKey = (sid: string): string => `session:${sid}`;
  const mfaAttemptKey = (userId: string): string => `mfa:attempts:${userId}`;
  const MFA_MAX_ATTEMPTS = 5;
  const MFA_LOCK_MS = 15 * 60 * 1000;
  const mfaAttemptExceeded = async (userId: string): Promise<boolean> => {
    const count = await redis.incr(mfaAttemptKey(userId));
    if (count === 1) await redis.pexpire(mfaAttemptKey(userId), MFA_LOCK_MS);
    return count > MFA_MAX_ATTEMPTS;
  };
  const clearMfaAttempts = async (userId: string): Promise<void> => {
    await redis.del(mfaAttemptKey(userId));
  };

  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "auth" });
  });

  const deny = (reply: FastifyReply, status: number, code: string, message: string, details?: string): FastifyReply => {
    const err: { code: string; message: string; details?: string } = { code, message };
    if (details) err.details = details;
    return reply.code(status).send({ request_id: "", error: err });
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
    // The gateway establishes identity from the token, but a suspension has to
    // take effect immediately on every downstream call. Trusting x-user-id
    // alone left suspended accounts able to keep using any route they already
    // had a token for (including logout-all's peers in other services).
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
    await repo.revokeAllSessions(userId);
    for (const s of sessions) await redis.del(sessionKey(s.id));
  };

  // ---------- Public: register ----------
  app.post("/v1/auth/register", async (req, reply) => {
    const parsed = registerBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid register payload");
    }
    const body = parsed.data;

    // One response for every collision: distinct messages let an attacker
    // enumerate which usernames, emails and phones already have accounts.
    if (
      (await repo.usernameExists(body.username)) ||
      (body.email && (await repo.emailExists(body.email))) ||
      (body.phone && (await repo.phoneExists(body.phone)))
    ) {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "an account with those details already exists");
    }

    const user = await repo.createUser({
      id: newUuid(),
      fullName: body.fullName ?? null,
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
    const parsed = loginWithTotpBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid login payload");
    }
    const body = parsed.data;
    const user = await repo.findByLogin(body.login);
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "wrong login or password");
    }
    if (user.status === "deleted") {
      return deny(reply, 403, ERROR_CODES.ACCOUNT_SUSPENDED, "account is closed");
    }
    if (user.status !== "active" && user.status !== "dormant") {
      return deny(reply, 403, ERROR_CODES.ACCOUNT_SUSPENDED, "account is suspended");
    }

    /**
     * A password is not enough once MFA is enrolled. The previous login route
     * issued a full token pair straight after the password check, so an MFA
     * enrolment only protected sensitive operations, not the account itself:
     * anyone with the password could log in and use every non-MFA route.
     *
     * Fail closed on a missing secret as well as a bad code -- a partially
     * written enrolment must never become a password-only login path.
     */
    const mfaEnabled = await redis.get(`mfa:enabled:${user.id}`) === "1";
    if (mfaEnabled) {
      if (!body.totp) {
        return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "MFA code required");
      }
      // Share the budget with the other TOTP verifications so a login form
      // cannot be used to guess codes without limit.
      if (await mfaAttemptExceeded(user.id)) {
        return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many verification attempts");
      }
      const secret = await redis.get(`mfa:secret:${user.id}`);
      if (!secret || !verifyTOTP(secret, body.totp)) {
        return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "invalid MFA code");
      }
      await clearMfaAttempts(user.id);
    }

    // dormant accounts are re-activated on a successful login
    if (user.status === "dormant") {
      await repo.updateStatus(user.id, "active");
      await repo.updateLastActivity(user.id);
      user.status = "active";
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
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid refresh payload");
    }
    const result = verifyRefreshToken(env.JWT_REFRESH_SECRET, parsed.data.refreshToken);
    if (!result.ok) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid refresh token");
    }
    // Look the session up by the signed `sid`, not by the hash: after rotation
    // the old token's hash no longer matches, and a hash-only lookup would
    // return "invalid token" without revoking the stolen session family.
    const session = await repo.findSessionById(result.sessionId);
    if (!session || session.userId !== result.userId || session.revoked || new Date(session.expiresAt).getTime() < Date.now()) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "refresh token revoked or expired");
    }
    const user = await repo.findById(session.userId);
    if (!user || user.status !== "active") {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "session user unavailable");
    }

    const nowMs = Date.now();
    const presentedHash = hashRefreshToken(parsed.data.refreshToken);
    if (!safeEqual(session.refreshTokenHash, presentedHash)) {
      await revokeAllUserSessions(user.id);
      await redis.del(sessionKey(session.id));
      await publish("session.revoked", { userId: user.id });
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "refresh token reuse detected");
    }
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
    const rotated = await repo.rotateSession(
      session.id,
      presentedHash,
      hashRefreshToken(pair.refreshToken),
      new Date(nowMs + env.REFRESH_TOKEN_TTL_MS).toISOString(),
    );
    if (!rotated) {
      // Concurrent use of one refresh token, or a replay after rotation: kill
      // the whole family rather than letting the thief mint fresh pairs.
      await revokeAllUserSessions(user.id);
      await redis.del(sessionKey(session.id));
      await publish("session.revoked", { userId: user.id });
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "refresh token reuse detected");
    }
    // same session id stays authoritative for revoke-all; refresh its Redis TTL
    await redis.set(sessionKey(session.id), user.id, "PX", env.REDIS_SESSION_TTL_MS);

    return reply.code(200).send(
      publicSend(req, { user: toUserPublic(user), tokens: { accessToken: pair.accessToken, refreshToken: pair.refreshToken }, sessionId: session.id }),
    );
  });

  // ---------- Authenticated: logout / logout-all / me / sessions ----------
  app.post("/v1/auth/logout", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const sid = headerString(req.headers, "x-session-id");
    if (sid) {
      const session = await repo.findSessionById(sid);
      if (session && session.userId === auth.user.id) {
        await repo.revokeSession(sid);
        await redis.del(sessionKey(sid));
        // The socket bound to this session is a live credential too. Without
        // the event it kept receiving private events until the JWT expired.
        await publish("session.revoked", { userId: auth.user.id, sid });
      }
    } else {
      await revokeAllUserSessions(auth.user.id);
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.post("/v1/auth/logout-all", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    await revokeAllUserSessions(auth.user.id);
    await publish("session.revoked", { userId: auth.user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.get("/v1/auth/me", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    return reply.code(200).send(publicSend(req, { user: toUserPublic(auth.user) }));
  });

  app.get("/v1/auth/sessions", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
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
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    if (!(await verifyPassword(parsed.data.currentPassword, auth.user.passwordHash))) {
      return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "current password is wrong");
    }
    await repo.updatePassword(auth.user.id, await hashPassword(parsed.data.newPassword));
    // A password change after a suspected compromise must evict every existing
    // refresh token and socket, not just leave them valid until expiry.
    await revokeAllUserSessions(auth.user.id);
    await publish("session.revoked", { userId: auth.user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // ---------- Public: password forgot/reset ----------
  app.post("/v1/auth/password/forgot", async (req, reply) => {
    const parsed = forgotPasswordBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const user = await repo.findByLogin(parsed.data.login);
    const already = await redis.get(`otp:ratelimit:${parsed.data.login}`);
    if (already) {
      return reply.code(200).send(publicSend(req, { ok: true }));
    }
    if (user) {
      const otp = generateOtp();
      await repo.createPasswordReset({
        id: newUuid(),
        userId: user.id,
        otpHash: hashOtp(otp, env.OTP_HMAC_SECRET),
        expiresAt: new Date(Date.now() + RESET_OTP_TTL_MS).toISOString(),
      });
      await otpSend(user.id, otp);
      await redis.set(`otp:ratelimit:${parsed.data.login}`, "1", "PX", 60_000);
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.post("/v1/auth/password/reset", async (req, reply) => {
    const parsed = resetPasswordBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const user = await repo.findByLogin(parsed.data.login);
    if (!user) {
      // Same answer as a wrong OTP: the endpoint must not disclose whether an
      // account exists for the submitted login.
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "wrong OTP");
    }
    const resets = await repo.listOpenResetsByUser(user.id);
    const reset = resets[0];
    if (!reset || reset.used || new Date(reset.expiresAt).getTime() < Date.now()) {
      // Same response as a wrong code; whether a reset was ever requested is
      // itself account state and must not be disclosed here.
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "wrong OTP");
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
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "too many attempts");
    }
    if (!safeEqual(reset.otpHash, hashOtp(parsed.data.otp, env.OTP_HMAC_SECRET))) {
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "wrong OTP");
    }
    await repo.markResetUsed(reset.id);
    await repo.updatePassword(user.id, await hashPassword(parsed.data.newPassword));
    await revokeAllUserSessions(user.id);
    await publish("session.revoked", { userId: user.id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // ---------- Email verification (Phase 6 addition) ----------
  app.post("/v1/auth/verification/resend", async (req, reply) => {
    const parsed = verificationResendBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const email = parsed.data.email.trim().toLowerCase();
    if (!(await claimVerificationResend(email))) {
      reply.header("retry-after", String(Math.ceil(VERIFICATION_RESEND_WINDOW_MS / 1000)));
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many verification requests");
    }
    const user = await repo.findByLogin(email);
    if (!user || !user.email || user.email.toLowerCase() !== email || user.status !== "active") {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "no active account for that email address");
    }
    if (!sendVerification) {
      // A deployed provider is mandatory before this route may claim success.
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "email verification is not configured for this deployment");
    }
    try {
      await sendVerification(user.id, user.email, verificationLink(issueVerificationToken(user)));
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "verification email could not be delivered");
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.post("/v1/auth/verification/verify", async (req, reply) => {
    const parsed = verificationConfirmBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid payload");
    }
    const claims = readVerificationToken(parsed.data.token);
    if (!claims || claims.exp <= Date.now()) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid or expired verification link");
    }
    const user = await repo.findById(claims.sub);
    if (!user || !user.email || user.email.toLowerCase() !== claims.email.toLowerCase() || user.status !== "active") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid or expired verification link");
    }
    const verified = await repo.markEmailVerified(user.id, user.email);
    if (!verified) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid or expired verification link");
    }
    return reply.code(200).send(publicSend(req, { user: toUserPublic(verified) }));
  });

  // ---------- User profile ----------
  app.get("/v1/user/profile", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    return reply.code(200).send(publicSend(req, { profile: toUserPublic(auth.user) }));
  });

  app.patch("/v1/user/profile", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { username?: string; avatarUrl?: string | null };
    if (body.username !== undefined) {
      if (typeof body.username !== "string" || !/^[a-zA-Z0-9_]{3,20}$/.test(body.username)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid username");
      }
      if (body.username !== auth.user.username && (await repo.usernameExists(body.username))) {
        return deny(reply, 409, ERROR_CODES.DUPLICATE, "username already taken");
      }
    }
    const updated = await repo.updateProfile(auth.user.id, body);
    return reply.code(200).send(publicSend(req, { profile: updated ? toUserPublic(updated) : null }));
  });

  app.patch("/v1/user/settings", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { language?: string; theme?: string };
    const updated = await repo.updateSettings(auth.user.id, body);
    return reply.code(200).send(publicSend(req, { user: updated ? toUserPublic(updated) : null }));
  });

  // ---------- Internal (service token) ----------
  const internalAuth = (req: { headers: Record<string, unknown> }): boolean => {
    return serviceTokenOk(req.headers, env.SERVICE_TOKEN);
  };

  app.get("/internal/users/:id", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    return reply.code(200).send(publicSend(req, { user: toUserPublic(user) }));
  });

  app.get("/internal/users/:id/devices", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    const devices = await repo.listDevicesForUser(id);
    return reply.code(200).send(publicSend(req, { devices }));
  });

  app.patch("/internal/users/:id/status", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: string };
    if (body.status !== "active" && body.status !== "suspended") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be active or suspended");
    }
    await repo.updateStatus(id, body.status);
    if (body.status === "suspended") {
      await revokeAllUserSessions(id);
      await publish("session.revoked", { userId: id });
    }
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  app.get("/internal/devices/:deviceId/users", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { deviceId } = req.params as { deviceId: string };
    const userIds = await repo.findUsersForDevice(deviceId);
    return reply.code(200).send(publicSend(req, { userIds }));
  });

  // Used by the admin-risk service (POST /v1/admin/users/:id/logout-all →
  // Auth internal): revoke every active session of a user, publish
  // session.revoked, and drop the Redis liveness keys.
  app.post("/internal/users/:id/logout-all", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    await revokeAllUserSessions(id);
    await publish("session.revoked", { userId: id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // Dormancy: mark inactive accounts as dormant. Threshold in days.
  app.post("/internal/dormancy/run", async (req, reply) => {
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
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
    if (!internalAuth(req)) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    const { id } = req.params as { id: string };
    const user = await repo.findById(id);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    await revokeAllUserSessions(id);
    await repo.deleteUser(id);
    await publish("session.revoked", { userId: id });
    return reply.code(200).send(publicSend(req, { ok: true }));
  });

  // Player-facing account closure. Requires an authenticated session; revokes
  // all sessions and erases identity data. Financial ledger rows are retained
  // (anonymised user_id) for audit/compliance.
  app.delete("/v1/auth/account", async (req, reply) => {
    const authed = await authedUser(req);
    if (!authed) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "not authenticated");
    const userId = authed.user.id;
    await revokeAllUserSessions(userId);
    await repo.deleteUser(userId);
    await publish("session.revoked", { userId });
    return reply.code(200).send({ success: true, message: "Account closed and data erased" });
  });

  // ---------- MFA / TOTP ----------
  const MFA_TTL_MS = 10 * 60 * 1000; // pending enrollment window

  app.get("/v1/auth/mfa/status", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const enabled = await redis.get(`mfa:enabled:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: enabled === "1" }));
  });

  app.post("/v1/auth/mfa/enroll", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const existing = await redis.get(`mfa:enabled:${auth.user.id}`);
    if (existing === "1") {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "MFA already enabled");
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
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { code?: string };
    if (!body.code || !/^\d{6}$/.test(body.code)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "6-digit code required");
    }
    const secret = await redis.get(`mfa:pending:${auth.user.id}`);
    if (!secret) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "no pending enrollment; call /v1/auth/mfa/enroll first");
    }
    if (await mfaAttemptExceeded(auth.user.id)) {
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many verification attempts");
    }
    if (!verifyTOTP(secret, body.code)) {
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "invalid verification code");
    }
    await clearMfaAttempts(auth.user.id);
    await redis.set(`mfa:enabled:${auth.user.id}`, "1");
    await redis.set(`mfa:secret:${auth.user.id}`, secret);
    await redis.del(`mfa:pending:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: true }));
  });

  app.post("/v1/auth/mfa/disable", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const body = (req.body ?? {}) as { code?: string; password?: string };
    const enabled = await redis.get(`mfa:enabled:${auth.user.id}`);
    if (enabled !== "1") {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "MFA not enabled");
    }
    if (!body.code || !/^\d{6}$/.test(body.code) || typeof body.password !== "string") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "current code and password required");
    }
    if (await mfaAttemptExceeded(auth.user.id)) {
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many verification attempts");
    }
    const secret = await redis.get(`mfa:secret:${auth.user.id}`);
    if (!secret || !verifyTOTP(secret, body.code)) {
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "invalid verification code");
    }
    if (!(await verifyPassword(body.password, auth.user.passwordHash))) {
      return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "password is wrong");
    }
    await clearMfaAttempts(auth.user.id);
    await redis.del(`mfa:enabled:${auth.user.id}`);
    await redis.del(`mfa:secret:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: false }));
  });

  return app;
}
