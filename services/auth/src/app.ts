import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import {
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  ERROR_CODES,
  loginBodySchema,
  refreshBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  consentSchema,
  consentIsCurrent,
  consentStatus,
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
import { canonicalEmail, canonicalPhone } from "./identity.js";
import { buildOtpDelivery, otpSenderFromDelivery, type OtpSender } from "./otp-delivery.js";
import { newUuid, hashPassword, verifyPassword, generateOtp, hashOtp } from "./crypto.js";
import {
  hashRefreshToken,
  mintRefreshTokenPair,
  verifyRefreshToken,
} from "./tokens.js";
import {
  generateTOTPSecret,
  verifyTOTPStep,
  totpURL,
  TOTP_STEP_MS,
} from "./totp.js";

const RESET_OTP_MAX_ATTEMPTS = 5;
const RESET_OTP_TTL_MS = 10 * 60 * 1000;

export type PublishEvent = (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
export type { OtpSender };

export interface AuthBuildOptions {
  env: AuthEnv;
  repo: AuthRepository;
  redis: Redis;
  /** Event publisher. Defaults to a real EventBus over env.REDIS_URL. */
  publish?: PublishEvent;
  /** OTP delivery adapter (console/mock for local per 05_SERVICE_LOGIC.md). */
  sendOtp?: OtpSender;
  /** Outbound fetch for peer erasure calls; injectable so tests see the calls. */
  fetchImpl?: typeof fetch;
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

/** Prefer a deliverable address; username is a last resort for legacy accounts. */
function otpDestination(user: AuthUserRow): string | null {
  if (user.email) return canonicalEmail(user.email);
  if (user.phone) return canonicalPhone(user.phone);
  return user.username ?? null;
}

export async function buildAuthService(opts: AuthBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis, sendOtp } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  // Use the same trusted-proxy policy as the gateway so device/login records
  // carry the player's canonical IP, never the gateway's internal address.
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, trustProxy: env.TRUSTED_PROXY_IPS });
  registerErrorHandler(app as any);

  /**
   * Delivery is always real: webhook in production, console locally. The
   * injected adapter exists for tests, but neither adapter logs the code to
   * the structured logger, and neither logs the destination (PII).
   */
  const otpSend: OtpSender = sendOtp ?? otpSenderFromDelivery(buildOtpDelivery(env));
  const peerFetch = opts.fetchImpl ?? fetch;

  /**
   * Erase this user's personal data from the services that hold it.
   *
   * Account closure used to anonymise only the auth row: the wallet, the bet
   * history and the responsible-gaming records stayed behind even though each
   * of those services already exposed an internal DELETE for exactly this. The
   * calls are best-effort and logged -- the identity is already gone, so a
   * peer outage must neither resurrect the account nor fail the closure -- and
   * a 404 means the peer simply had nothing.
   */
  const erasePeerData = async (
    userId: string,
    log: { warn: (obj: Record<string, unknown>, msg: string) => void },
  ): Promise<void> => {
    const peers: Array<[string, string | undefined]> = [
      ["wallet", env.WALLET_URL],
      ["history", env.HISTORY_URL],
      ["responsible-gaming", env.RESPONSIBLE_GAMING_URL],
      ["chat", env.CHAT_URL],
      ["personalization", env.PERSONALIZATION_URL],
      ["leaderboard", env.LEADERBOARD_URL],
      ["referral", env.REFERRAL_URL],
    ];
    await Promise.all(peers.map(async ([name, base]) => {
      if (!base) return;
      try {
        const res = await peerFetch(`${base.replace(/\/$/, "")}/internal/users/${encodeURIComponent(userId)}`, {
          method: "DELETE",
          headers: { "x-service-token": env.SERVICE_TOKEN },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok && res.status !== 404) {
          log.warn({ userId, peer: name, status: res.status }, "peer erasure failed");
        }
      } catch (err) {
        log.warn({ userId, peer: name, err }, "peer erasure unreachable");
      }
    }));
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

  /**
   * TOTP codes stay valid for the whole ±1-step window (~90s), so without a
   * claim one code could authorise several logins/enrollments/disables. SET NX
   * is atomic: under concurrent requests exactly one caller can claim a step.
   * The TTL matches the window, after which that step can no longer verify.
   */
  const claimTotpStep = async (userId: string, step: number): Promise<boolean> => {
    const claimed = await redis.set(
      `mfa:totp:used:${userId}:${step}`,
      "1",
      "PX",
      TOTP_STEP_MS * 3,
      "NX",
    );
    return claimed === "OK";
  };
  const consumeTotp = async (userId: string, secret: string | null, code: string): Promise<boolean> => {
    if (!secret) return false;
    const step = verifyTOTPStep(secret, code);
    return step !== null && (await claimTotpStep(userId, step));
  };

  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "auth" });
  });

  // Readiness is dependency-aware: a pod with a broken DB connection must not
  // receive traffic just because the HTTP server is up.
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.findByLogin("00000000-0000-0000-0000-000000000000");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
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

    // Consent to the current legal documents is a precondition of an account,
    // not a client-side courtesy: the versions are compared here against the
    // shared constants, so an older client cannot register against a stale or
    // missing acceptance.
    const accepted = body.consent;
    if (!accepted || !consentIsCurrent(accepted)) {
      return deny(reply, 400, ERROR_CODES.CONSENT_REQUIRED, "the current Terms and Privacy Policy must be accepted");
    }

    // One response for every collision: distinct messages let an attacker
    // enumerate which usernames, emails and phones already have accounts.
    if (
      (await repo.usernameExists(body.username)) ||
      (body.email && (await repo.emailExists(body.email))) ||
      (body.phone && (await repo.phoneExists(body.phone)))
    ) {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "an account with those details already exists");
    }

    // The preflight checks above give a fast, non-enumerating 409, but only
    // this transactionally locked claim is authoritative: a concurrent pair of
    // registrations can otherwise both pass the checks and create a username
    // that shadows another account's phone login.
    const user = await repo.createUserIfUnused({
      id: newUuid(),
      username: body.username,
      email: body.email ?? null,
      phone: body.phone ?? null,
      passwordHash: await hashPassword(body.password),
      language: "en",
      theme: "dark",
    });
    if (!user) {
      return deny(reply, 409, ERROR_CODES.DUPLICATE, "an account with those details already exists");
    }

    // Append-only evidence: which documents this account accepted, and when.
    await repo.recordConsent({
      userId: user.id,
      termsVersion: accepted.termsVersion,
      privacyVersion: accepted.privacyPolicyVersion,
    });

    const issued = await issueTokens(user, body.deviceId, req.ip, body.appVersion);

    await publish("user.registered", {
      userId: user.id,
      username: user.username,
      referralCode: body.referralCode,
      deviceId: body.deviceId,
      // An explicit declaration is not identity evidence and never sets an
      // attestation to `verified`, but it is an auditable part of registration.
      ageConfirmed: body.ageConfirmed === true,
    });

    return reply.code(201).send(
      publicSend(req, { user: toUserPublic(user), tokens: issued.tokens }),
    );
  });

  // ---------- Public: login ----------
  app.post("/v1/auth/login", async (req, reply) => {
    const parsed = loginBodySchema.safeParse(req.body);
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
    // dormant accounts are re-activated on a successful login
    if (user.status === "dormant") {
      await repo.updateStatus(user.id, "active");
      await repo.updateLastActivity(user.id);
      user.status = "active";
    }
    if (user.status !== "active") {
      return deny(reply, 403, ERROR_CODES.ACCOUNT_SUSPENDED, "account is suspended");
    }

    // Password alone must never issue a session for an MFA-enrolled player.
    // The first attempt returns MFA_REQUIRED so the client can show the code
    // field; every supplied code is verified and consumed exactly once.
    if ((await redis.get(`mfa:enabled:${user.id}`)) === "1") {
      if (!body.code) {
        return deny(reply, 422, ERROR_CODES.MFA_REQUIRED, "a TOTP code is required");
      }
      if (await mfaAttemptExceeded(user.id)) {
        return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many verification attempts");
      }
      const secret = await redis.get(`mfa:secret:${user.id}`);
      if (!(await consumeTotp(user.id, secret, body.code))) {
        return deny(reply, 422, ERROR_CODES.INVALID_OTP, "invalid or already used TOTP code");
      }
      await clearMfaAttempts(user.id);
    }

    // track activity
    await repo.updateLastActivity(user.id);
    const issued = await issueTokens(user, body.deviceId, req.ip, body.appVersion);

    await publish("user.login", { userId: user.id, deviceId: body.deviceId, ip: req.ip });

    return reply.code(200).send(
      publicSend(req, {
        user: toUserPublic(user),
        tokens: issued.tokens,
        sessionId: issued.sessionId,
        // `required` is true when no acceptance exists or a document changed
        // since it: the client shows the consent screen again before the app.
        consent: consentStatus(await repo.latestConsent(user.id)),
      }),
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
    return reply.code(200).send(publicSend(req, {
      user: toUserPublic(auth.user),
      consent: consentStatus(await repo.latestConsent(auth.user.id)),
    }));
  });

  /**
   * Re-accept the legal documents after a version change.
   *
   * The client only gets here from the `consent.required` flag on login/me; the
   * versions are re-validated against the current constants so a stale client
   * cannot record an acceptance of text it never showed.
   */
  app.post("/v1/auth/consent", async (req, reply) => {
    const auth = await authedUser(req);
    if (!auth) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = consentSchema.safeParse(req.body);
    if (!parsed.success || !consentIsCurrent(parsed.data)) {
      return deny(reply, 400, ERROR_CODES.CONSENT_REQUIRED, "the current Terms and Privacy Policy must be accepted");
    }
    await repo.recordConsent({
      userId: auth.user.id,
      termsVersion: parsed.data.termsVersion,
      privacyVersion: parsed.data.privacyPolicyVersion,
    });
    return reply.code(200).send(publicSend(req, { consent: consentStatus(parsed.data) }));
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
        // Only the HMAC is persisted; the code exists in the delivery hand-off.
        otpHash: hashOtp(otp, env.OTP_HMAC_SECRET),

        expiresAt: new Date(Date.now() + RESET_OTP_TTL_MS).toISOString(),
      });
      const destination = otpDestination(user);
      if (destination === null) {
        app.log.error({ event: "auth_otp_no_destination" }, "password reset has no delivery destination");
      } else {
        try {
          await otpSend(user.id, otp, destination);
          app.log.info({ event: "auth_otp_sent" }, "auth otp handed to delivery provider");
        } catch (err) {
          // Reply stays identical to the "no such account" path: a delivery
          // failure must not become an account-existence oracle. Neither the
          // code, the destination nor the webhook URL/token is logged.
          app.log.error({ err, event: "auth_otp_delivery_failed" }, "otp delivery failed");
        }
      }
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
    await erasePeerData(id, req.log);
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
    await erasePeerData(userId, req.log);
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
    if (!(await consumeTotp(auth.user.id, secret, body.code))) {
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "invalid or already used verification code");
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
    // Check the password before consuming the code: a mistyped password must
    // not burn a valid TOTP step the operator/player still needs.
    if (!(await verifyPassword(body.password, auth.user.passwordHash))) {
      return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "password is wrong");
    }
    const secret = await redis.get(`mfa:secret:${auth.user.id}`);
    if (!(await consumeTotp(auth.user.id, secret, body.code))) {
      return deny(reply, 422, ERROR_CODES.INVALID_OTP, "invalid or already used verification code");
    }
    await clearMfaAttempts(auth.user.id);
    await redis.del(`mfa:enabled:${auth.user.id}`);
    await redis.del(`mfa:secret:${auth.user.id}`);
    return reply.code(200).send(publicSend(req, { mfaEnabled: false }));
  });

  return app;
}
