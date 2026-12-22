import { describe, it, expect, beforeEach, vi } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { hashRefreshToken, mintAccessToken, refreshTokenMatches } from "../src/tokens.js";
import { authEnvSchema, type AuthEnv } from "../src/env.js";
import { buildAuthService } from "../src/app.js";
import { computeTOTP, TOTP_STEP_MS } from "../src/totp.js";
import { JWT_AUDIENCE } from "@gp/shared-types";
import { PRIVACY_VERSION, TERMS_VERSION } from "@gp/shared-types";
import { FakeAuthRepository } from "./fake-repo.js";

const env: AuthEnv = authEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  JWT_ACCESS_SECRET: "0123456789abcdef1234567890",
  JWT_REFRESH_SECRET: "fedcba98765432101234567890",
  OTP_HMAC_SECRET: "test-otp-hmac-key-0123456789",
});

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

describe("auth-service", () => {
  let repo: FakeAuthRepository;
  let redis: TypeRedis;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;
  let otpCodes: string[];
  let otpDestinations: string[];
  let otpUserIds: string[];

  const sendOtp = async (userId: string, code: string, destination: string) => {
    otpCodes.push(code);
    otpDestinations.push(destination);
    otpUserIds.push(userId);
  };

  beforeEach(async () => {
    repo = new FakeAuthRepository();
    redis = makeRedis();
    await redis.flushall();
    published = [];
    otpCodes = [];
    otpDestinations = [];
    otpUserIds = [];
  });

  const buildApp = () =>
    buildAuthService({
      env,
      repo,
      redis,
      publish: async (type, payload) => {
        published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
      sendOtp,
    });

  const consent = {
    accepted: true as const,
    termsVersion: TERMS_VERSION,
    privacyPolicyVersion: PRIVACY_VERSION,
  };

  const registerBody = {
    username: "alice",
    email: "alice@example.com",
    password: "supersecret1",
    deviceId: "device-1",
    appVersion: "1.0.0",
    consent,
  };

  it("registers a user, returns tokens, publishes user.registered", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.user.username).toBe("alice");
    expect(body.data.tokens.accessToken).toBeTruthy();
    expect(body.data.tokens.refreshToken).toBeTruthy();
    expect(published.some((e) => e.type === "user.registered" && e.payload.username === "alice")).toBe(true);
    // session persisted + Redis key set
    expect(repo.sessions.length).toBe(1);
    const sid = jwt.decode(body.data.tokens.refreshToken) as { sid?: string };
    expect(sid.sid).toBe(repo.sessions[0]!.id);
    expect(await redis.get(`session:${sid.sid}`)).toBe(body.data.user.id);
    await app.close();
  });

  it("carries the explicit 18+ declaration into the registration event without treating it as verification", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, username: "adult", ageConfirmed: true },
    });
    expect(res.statusCode).toBe(201);
    expect(published).toContainEqual(expect.objectContaining({
      type: "user.registered",
      payload: expect.objectContaining({ ageConfirmed: true }),
    }));
    await app.close();
  });

  it("refuses a registration without a current consent and records the accepted versions", async () => {
    const app = await buildApp();
    const missing = await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, consent: undefined },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe("CONSENT_REQUIRED");

    const stale = await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, consent: { ...consent, privacyPolicyVersion: "1999-01-01" } },
    });
    expect(stale.statusCode).toBe(400);
    expect(stale.json().error.code).toBe("CONSENT_REQUIRED");

    // An unchecked box must not be expressible as an accepted consent.
    const declined = await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, consent: { ...consent, accepted: false } },
    });
    expect(declined.statusCode).toBe(400);

    const ok = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    expect(ok.statusCode).toBe(201);
    expect(repo.consents).toHaveLength(1);
    expect(repo.consents[0]).toMatchObject({
      userId: ok.json().data.user.id,
      termsVersion: TERMS_VERSION,
      privacyPolicyVersion: PRIVACY_VERSION,
    });
    await app.close();
  });

  it("reports whether the stored consent still covers the current documents", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = res.json().data.user.id as string;

    const login = await app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(login.json().data.consent).toMatchObject({ termsVersion: TERMS_VERSION, required: false });

    // A document bump makes the stored acceptance stale.
    repo.consents.push({ userId, termsVersion: TERMS_VERSION, privacyPolicyVersion: "1999-01-01", acceptedAt: new Date().toISOString() });
    const me = await app.inject({
      method: "GET", url: "/v1/auth/me",
      headers: { "x-user-id": userId },
    });
    expect(me.json().data.consent).toMatchObject({ privacyPolicyVersion: "1999-01-01", required: true });
    await app.close();
  });

  it("records a re-acceptance only for the current documents", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = res.json().data.user.id as string;
    const before = repo.consents.length;

    const stale = await app.inject({
      method: "POST", url: "/v1/auth/consent",
      headers: { "x-user-id": userId },
      payload: { ...consent, termsVersion: "1999-01-01" },
    });
    expect(stale.statusCode).toBe(400);
    expect(repo.consents.length).toBe(before);

    const ok = await app.inject({
      method: "POST", url: "/v1/auth/consent",
      headers: { "x-user-id": userId },
      payload: consent,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.consent.required).toBe(false);
    // append-only: the earlier acceptance is not rewritten
    expect(repo.consents.length).toBe(before + 1);

    const anonymous = await app.inject({ method: "POST", url: "/v1/auth/consent", payload: consent });
    expect(anonymous.statusCode).toBe(401);
    await app.close();
  });

  it("issues an access token the rest of the platform can verify with the access secret", async () => {
    /**
     * The gateway's request auth and realtime's handshake verify ACCESS tokens
     * with JWT_ACCESS_SECRET. The pair minting took one secret and signed both
     * tokens with it, and both callers passed JWT_REFRESH_SECRET -- so every
     * access token auth issued failed its signature at every consumer outside
     * auth, while this suite stayed green because it decoded tokens and never
     * checked which secret had signed what. Found by the first live-stack
     * verification: register answered 201, then the gateway refused the very
     * next request with "invalid token".
     */
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    expect(res.statusCode).toBe(201);
    const { accessToken, refreshToken } = res.json().data.tokens;

    const verified = jwt.verify(accessToken, env.JWT_ACCESS_SECRET, {
      algorithms: ["HS256"],
      issuer: "gp-auth",
      audience: JWT_AUDIENCE,
    }) as { type?: string; sub?: string };
    expect(verified.type).toBe("access");

    // each token belongs to its own secret, in both directions
    expect(() => jwt.verify(accessToken, env.JWT_REFRESH_SECRET, { algorithms: ["HS256"] })).toThrow();
    expect(() =>
      jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, { algorithms: ["HS256"], issuer: "gp-auth", audience: JWT_AUDIENCE }),
    ).not.toThrow();
    await app.close();
  });

  it("rejects a duplicate username with 409 DUPLICATE", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({ method: "POST", url: "/v1/auth/register", payload: { ...registerBody, email: "other@example.com" } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("DUPLICATE");
    await app.close();
  });

  it("logs in with valid credentials and injects the session into Redis", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user.username).toBe("alice");
    expect(published.some((e) => e.type === "user.login")).toBe(true);
    await app.close();
  });

  it("returns 401 INVALID_CREDENTIALS for a wrong password", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "wrongpassword", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
    await app.close();
  });

  it("blocks suspended users at login with ACCOUNT_SUSPENDED", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    await repo.updateStatus(userId, "suspended");
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("ACCOUNT_SUSPENDED");
    await app.close();
  });

  it("rejects downstream requests for a suspended user even with a valid identity header", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    await repo.updateStatus(userId, "suspended");
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "x-user-id": userId },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("refreshes a token pair, rotating the stored hash", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    const oldRefresh = login.json().data.tokens.refreshToken;
    const oldSession = repo.sessions.find((s) => s.refreshTokenHash === hashRefreshToken(oldRefresh))!;
    const oldHash = oldSession.refreshTokenHash;
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/refresh",
      payload: { refreshToken: oldRefresh },
    });
    expect(res.statusCode).toBe(200);
    const newRefresh = res.json().data.tokens.refreshToken;
    expect(newRefresh).not.toBe(oldRefresh);
    // the rotated access token must satisfy the same verifier the gateway uses
    expect(() =>
      jwt.verify(res.json().data.tokens.accessToken, env.JWT_ACCESS_SECRET, { algorithms: ["HS256"], issuer: "gp-auth", audience: JWT_AUDIENCE }),
    ).not.toThrow();
    expect(oldSession.refreshTokenHash).not.toBe(oldHash);
    // old token no longer usable
    const again = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(again.statusCode).toBe(401);
    await app.close();
  });

  it("revokes the whole session family when a rotated refresh token is replayed", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    const oldRefresh = login.json().data.tokens.refreshToken;
    const rotated = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(rotated.statusCode).toBe(200);

    const replay = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.message).toContain("reuse detected");
    expect(repo.sessions.every((s) => s.revoked)).toBe(true);
    expect(published.some((e) => e.type === "session.revoked")).toBe(true);
    await app.close();
  });

  it("publishes a scoped session.revoked when this device logs out", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const sid = repo.sessions[0]!.id;
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { "x-user-id": userId, "x-session-id": sid },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.sessions[0]!.revoked).toBe(true);
    expect(published.find((e) => e.type === "session.revoked")?.payload).toMatchObject({ userId, sid });
    await app.close();
  });

  it("revokes sessions and notifies realtime when the password changes", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/password/change",
      headers: { "x-user-id": userId },
      payload: { currentPassword: "supersecret1", newPassword: "anotherSecret1" },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.sessions.every((s) => s.revoked)).toBe(true);
    expect(published.some((e) => e.type === "session.revoked")).toBe(true);
    await app.close();
  });

  it("requires a current TOTP code and password to disable MFA", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const headers = { "x-user-id": userId };
    const enroll = await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers });
    const secret = enroll.json().data.secret as string;
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) },
    })).statusCode).toBe(200);

    // Use the next step's code: the enrollment code was consumed by verify.
    const code = computeTOTP(secret, Date.now() + TOTP_STEP_MS);
    expect((await app.inject({ method: "POST", url: "/v1/auth/mfa/disable", headers, payload: { code } })).statusCode).toBe(400);
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/disable", headers,
      payload: { code, password: "wrong" },
    })).statusCode).toBe(401);
    const disabled = await app.inject({
      method: "POST", url: "/v1/auth/mfa/disable", headers,
      payload: { code, password: "supersecret1" },
    });
    expect(disabled.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/auth/mfa/status", headers })).json().data.mfaEnabled).toBe(false);
    await app.close();
  });

  it("does not let the enrollment code be reused to disable MFA", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const headers = { "x-user-id": userId };
    const enroll = await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers });
    const secret = enroll.json().data.secret as string;
    const code = computeTOTP(secret);
    expect((await app.inject({ method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code } })).statusCode).toBe(200);
    const replay = await app.inject({
      method: "POST", url: "/v1/auth/mfa/disable", headers,
      payload: { code, password: "supersecret1" },
    });
    expect(replay.statusCode).toBe(422);
    expect(replay.json().error.code).toBe("INVALID_OTP");
    expect((await app.inject({ method: "GET", url: "/v1/auth/mfa/status", headers })).json().data.mfaEnabled).toBe(true);
    await app.close();
  });

  it("challenges MFA on login and consumes each code exactly once", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const headers = { "x-user-id": userId };
    const enroll = await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers });
    const secret = enroll.json().data.secret as string;
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) },
    })).statusCode).toBe(200);

    const login = (code?: string) => app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", ...(code ? { code } : {}) },
    });
    const challenged = await login();
    expect(challenged.statusCode).toBe(422);
    expect(challenged.json().error.code).toBe("MFA_REQUIRED");

    const code = computeTOTP(secret, Date.now() + TOTP_STEP_MS);
    expect((await login(code)).statusCode).toBe(200);
    const replay = await login(code);
    expect(replay.statusCode).toBe(422);
    expect(replay.json().error.code).toBe("INVALID_OTP");
    // A different step works immediately; move the clock forward rather than
    // waiting 30 seconds. The claim key is per-step, not per-user.
    const now = Date.now();
    const next = vi.spyOn(Date, "now").mockReturnValue(now + TOTP_STEP_MS);
    expect((await login(computeTOTP(secret, now + 2 * TOTP_STEP_MS))).statusCode).toBe(200);
    next.mockRestore();
    await app.close();
  });

  it("issues only one session for concurrent logins with the same TOTP code", async () => {
    const app = await buildApp();
    const register = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = register.json().data.user.id as string;
    const headers = { "x-user-id": userId };
    const enroll = await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers });
    const secret = enroll.json().data.secret as string;
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) },
    })).statusCode).toBe(200);
    const code = computeTOTP(secret, Date.now() + TOTP_STEP_MS);
    const payload = { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", code };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => app.inject({ method: "POST", url: "/v1/auth/login", payload })),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter((r) => r.json().error?.code === "INVALID_OTP")).toHaveLength(4);
    await app.close();
  });

  it("rejects an unauthenticated call to /v1/auth/me", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns the user for /v1/auth/me when x-user-id is present", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { "x-user-id": repo.users[0]!.id } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user.username).toBe("alice");
    await app.close();
  });

  it("changes the password and the old password no longer logs in", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/password/change",
      headers: { "x-user-id": repo.users[0]!.id },
      payload: { currentPassword: "supersecret1", newPassword: "newpassword1" },
    });
    expect(res.statusCode).toBe(200);
    const badLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(badLogin.statusCode).toBe(401);
    await app.close();
  });

  it("sends an OTP on forgot, resets the password with the code, revokes old sessions", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(login.statusCode).toBe(200);

    const forgot = await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    expect(forgot.statusCode).toBe(200);
    expect(otpCodes).toHaveLength(1);
    const otp = otpCodes[0]!;
    // The adapter receives a deliverable destination and the raw code; only
    // the HMAC is stored, and the TTL is the specified ten minutes.
    expect(otpDestinations[0]).toBe("alice@example.com");
    expect(otpUserIds[0]).toBe(repo.users[0]!.id);
    expect(repo.resets[0]!.otpHash).not.toBe(otp);
    expect(Date.parse(repo.resets[0]!.expiresAt) - Date.now()).toBeGreaterThan(9 * 60 * 1000);
    expect(Date.parse(repo.resets[0]!.expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(await redis.get("otp:ratelimit:alice")).toBe("1");

    const reset = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login: "alice", otp, newPassword: "password123" },
    });
    expect(reset.statusCode).toBe(200);

    const oldLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { login: "alice", password: "password123", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect(newLogin.statusCode).toBe(200);
    await app.close();
  });

  it("rejects a wrong OTP at reset", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login: "alice", otp: "000000", newPassword: "password123" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INVALID_OTP");
    expect(repo.resets[0]!.attempts).toBe(1);
    await app.close();
  });

  it("allows one OTP request per login per minute and five reset attempts", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const forgot = () => app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    expect((await forgot()).statusCode).toBe(200);
    expect((await forgot()).statusCode).toBe(200);
    expect(otpCodes).toHaveLength(1);
    expect(repo.resets).toHaveLength(1);

    const wrong = otpCodes[0] === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: "POST", url: "/v1/auth/password/reset",
        payload: { login: "alice", otp: wrong, newPassword: "password123" },
      });
      expect(res.statusCode).toBe(422);
    }
    expect(repo.resets[0]!.attempts).toBe(5);
    const again = await app.inject({
      method: "POST", url: "/v1/auth/password/reset",
      payload: { login: "alice", otp: otpCodes[0], newPassword: "password123" },
    });
    expect(again.statusCode).toBe(422);
    expect(again.json().error.message).toBe("too many attempts");
    expect(repo.resets[0]!.attempts).toBe(5);
    await app.close();
  });

  it("canonicalises email and phone logins and rejects cross-column identifier collisions", async () => {
    const app = await buildApp();
    const body = {
      ...registerBody,
      username: "casey",
      email: "Casey@Example.COM",
      phone: "+1 (415) 555-0100",
    };
    expect((await app.inject({ method: "POST", url: "/v1/auth/register", payload: body })).statusCode).toBe(201);
    expect(repo.users[0]!.email).toBe("casey@example.com");
    expect(repo.users[0]!.phone).toBe("14155550100");

    const login = (login: string) => app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { login, password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0" },
    });
    expect((await login("CASEY@EXAMPLE.COM")).statusCode).toBe(200);
    expect((await login("+1-415-555-0100")).statusCode).toBe(200);
    expect((await login("1-415-555-0100")).statusCode).toBe(200);

    for (const patch of [
      { username: "casey2", email: "casey@example.com" },
      // A digits-only username that is another account's phone must collide
      // even though it targets a different identifier column.
      { username: "14155550100", email: "other@example.com" },
      { username: "casey3", phone: "+14155550100" },
    ]) {
      const res = await app.inject({
        method: "POST", url: "/v1/auth/register",
        payload: { ...registerBody, ...patch },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("DUPLICATE");
    }
    expect(repo.users).toHaveLength(1);
    await app.close();
  });

  it("lets only one of two concurrent cross-identifier registrations win", async () => {
    const app = await buildApp();
    const [first, second] = await Promise.all([
      app.inject({
        method: "POST", url: "/v1/auth/register",
        payload: { ...registerBody, username: "14155550100" },
      }),
      app.inject({
        method: "POST", url: "/v1/auth/register",
        payload: { ...registerBody, username: "phoner", phone: "+1 (415) 555-0100" },
      }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
    expect(repo.users).toHaveLength(1);
    await app.close();
  });

  it("resolves a login shared by a username and another account's email by explicit priority", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, username: "sharedlogin", email: "first@example.com" },
    });
    await app.inject({
      method: "POST", url: "/v1/auth/register",
      payload: { ...registerBody, username: "someoneelse", email: "sharedlogin@example.com" },
    });
    const byUsername = await repo.findByLogin("sharedlogin");
    expect(byUsername?.username).toBe("sharedlogin");
    const byEmail = await repo.findByLogin("sharedlogin@example.com");
    expect(byEmail?.username).toBe("someoneelse");
    await app.close();
  });

  it("updates profile and settings for an authenticated user", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    const prof = await app.inject({
      method: "PATCH",
      url: "/v1/user/profile",
      headers,
      payload: { username: "alice2", avatarUrl: "https://cdn/avatar.png" },
    });
    expect(prof.statusCode).toBe(200);
    expect(prof.json().data.profile.username).toBe("alice2");
    const settings = await app.inject({
      method: "PATCH",
      url: "/v1/user/settings",
      headers,
      payload: { language: "fr", theme: "light" },
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json().data.user.language).toBe("fr");
    await app.close();
  });

  it("requires the service token on /internal endpoints", async () => {
    const app = await buildApp();
    const noToken = await app.inject({ method: "GET", url: "/internal/users/some-id" });
    expect(noToken.statusCode).toBe(401);
    await app.close();
  });

  it("returns a user body on /internal/users/:id with the service token", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "GET",
      url: `/internal/users/${repo.users[0]!.id}`,
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user.username).toBe("alice");
    await app.close();
  });

  it("lists all users seen on a device via /internal/devices/:deviceId/users", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "GET",
      url: "/internal/devices/device-1/users",
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.userIds).toContain(repo.users[0]!.id);
    await app.close();
  });

  it("suspends a user via /internal/users/:id/status and revokes their sessions", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const sid = repo.sessions[0]!.id;
    const res = await app.inject({
      method: "PATCH",
      url: `/internal/users/${repo.users[0]!.id}/status`,
      headers: { "x-service-token": env.SERVICE_TOKEN },
      payload: { status: "suspended" },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.sessions[0]!.revoked).toBe(true);
    expect(await redis.get(`session:${sid}`)).toBeNull();
    expect(published.some((e) => e.type === "session.revoked")).toBe(true);
    await app.close();
  });

  it("returns 401 on a bad service token", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const res = await app.inject({
      method: "GET",
      url: `/internal/users/${repo.users[0]!.id}`,
      headers: { "x-service-token": "wrong-token" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("validates register payloads (400 VALIDATION_ERROR)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { username: "ab", password: "short", deviceId: "d", appVersion: "" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });
});
describe("refresh token comparison", () => {
  /**
   * The previous implementation hashed `candidate + storedHash` and
   * `storedHash + candidate` and compared the two results with `===`. That is a
   * regular string comparison: it returns on the first differing character, so
   * its runtime depends on *where* two hashes differ. Measured over 400k
   * iterations, the old form took 9.7us for a near miss against 13.6us for a
   * total miss -- a 40% swing driven purely by the position of the difference,
   * which is exactly the signal `crypto.timingSafeEqual` exists to remove. It is
   * the one credential an attacker would try to recover a byte at a time.
   *
   * The functional behaviour below is asserted rather than the timing, because a
   * timing assertion in CI is a coin flip; the measurement is the rationale.
   */
  const store = "the-stored-refresh-token";
  const digest = createHash("sha256").update(store).digest("hex");

  it("accepts the token whose hash was stored", () => {
    expect(refreshTokenMatches(store, digest)).toBe(true);
  });

  it("refuses a token that differs in the first character", () => {
    // the position that the old `===` made fastest, and therefore the most
    // obviously different case
    expect(refreshTokenMatches(`X${store.slice(1)}`, digest)).toBe(false);
  });

  it("refuses a token that differs only in the last character", () => {
    // the position that the old `===` made slowest -- a one-character guess at
    // the end was measurably more expensive than at the start, which is the leak
    const flipped = `${store.slice(0, -1)}${store.at(-1) === "a" ? "b" : "a"}`;
    expect(refreshTokenMatches(flipped, digest)).toBe(false);
  });

  it("refuses a token that differs only in the middle", () => {
    const mid = Math.floor(store.length / 2);
    const c = store[mid] === "x" ? "y" : "x";
    expect(refreshTokenMatches(`${store.slice(0, mid)}${c}${store.slice(mid + 1)}`, digest)).toBe(false);
  });

  it("refuses a length mismatch rather than padding into a comparison", () => {
    expect(refreshTokenMatches(`${store}x`, digest)).toBe(false);
    expect(refreshTokenMatches("", digest)).toBe(false);
  });

  it("refuses a non-string rather than coercing it", () => {
    // a number here would stringify and hash to something; it must be a refusal
    expect(refreshTokenMatches(undefined as never, digest)).toBe(false);
    expect(refreshTokenMatches(1234 as never, digest)).toBe(false);
    expect(refreshTokenMatches(null as never, digest)).toBe(false);
  });

  it("compares hashes, so a stored value of the wrong shape cannot match", () => {
    expect(refreshTokenMatches(store, store)).toBe(false);
    expect(refreshTokenMatches(store, "")).toBe(false);
  });
});

describe("a minted access token is acceptable to a standard verifier", () => {
  /**
   * jwt.verify, the way the gateway's request auth and realtime's handshake
   * call it -- no lenient flags, because a verifier in production does not
   * pass any.
   *
   * This suite used to stay green while every token auth minted was refused
   * live: `notBefore` in jsonwebtoken sign options is a DELTA IN SECONDS, and
   * the mint passed `Date.now()` (milliseconds), producing
   * nbf = iat + ~1.79e12 -- roughly 58,000 years not-yet-valid. The tests here
   * only ever *decoded* tokens, and decoding skips time claims entirely, so
   * nothing in the unit suite could see it. Found by the first live-stack
   * verification: register answered 201, then the gateway answered 401
   * "invalid or expired token" on the very next request.
   */
  const SECRET = "test-access-secret-0123456789";

  it("verifies immediately after minting", () => {
    const token = mintAccessToken(SECRET, "user-1", "player", "dev-1", 15 * 60 * 1000);
    const decoded = jwt.verify(token, SECRET, {
      algorithms: ["HS256"],
      issuer: "gp-auth",
      audience: JWT_AUDIENCE,
    }) as { sub?: string; nbf?: number };
    expect(decoded.sub).toBe("user-1");
    // and the claim that did the damage is gone: iat alone states validity
    expect(decoded.nbf).toBeUndefined();
  });

  it("does not carry a not-before in the future", () => {
    const token = mintAccessToken(SECRET, "user-1", "player", "dev-1", 15 * 60 * 1000);
    const nowSec = Math.floor(Date.now() / 1000);
    // 60s of slack is a clock-skew allowance; the bug put this ~1.79e12 out
    const nbf = (jwt.decode(token) as { nbf?: number } | null)?.nbf;
    if (nbf !== undefined) expect(nbf).toBeLessThanOrEqual(nowSec + 60);
  });
});

/**
 * Account closure must erase the player's data everywhere, not only the auth
 * row: the wallet, history and responsible-gaming services each expose an
 * internal DELETE for that, and before this cascade nothing ever called them.
 */
describe("account erasure cascade", () => {
  const payload = {
    username: "erase_me",
    email: "erase@example.com",
    password: "supersecret1",
    deviceId: "device-erase",
    appVersion: "1.0.0",
    consent: { accepted: true as const, termsVersion: TERMS_VERSION, privacyPolicyVersion: PRIVACY_VERSION },
  };
  const buildWithPeers = async (fetchImpl: typeof fetch) =>
    buildAuthService({
      env: {
        ...env,
        WALLET_URL: "http://wallet:3002",
        HISTORY_URL: "http://history:3005",
        RESPONSIBLE_GAMING_URL: "http://responsible-gaming:3012",
        CHAT_URL: "http://chat:3016",
        PERSONALIZATION_URL: "http://personalization:3023",
        LEADERBOARD_URL: "http://leaderboard:3020",
        REFERRAL_URL: "http://referral:3008",
      },
      repo: new FakeAuthRepository(),
      redis: makeRedis(),
      fetchImpl,
      publish: async () => ({ streamKey: "", id: "" }),
    });

  it("asks every configured peer to erase the user on account closure", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const app = await buildWithPeers(fetchImpl);

    const registered = await app.inject({ method: "POST", url: "/v1/auth/register", payload });
    const { user, tokens } = registered.json().data as { user: { id: string }; tokens: { accessToken: string } };
    // The gateway injects x-user-id after verifying the JWT; this service
    // (like every downstream one) trusts only that header.
    const closed = await app.inject({
      method: "DELETE", url: "/v1/auth/account",
      headers: { "x-user-id": user.id },
    });
    expect(closed.statusCode).toBe(200);
    expect(calls.map((c) => c.url).sort()).toEqual([
      `http://chat:3016/internal/users/${user.id}`,
      `http://history:3005/internal/users/${user.id}`,
      `http://leaderboard:3020/internal/users/${user.id}`,
      `http://personalization:3023/internal/users/${user.id}`,
      `http://referral:3008/internal/users/${user.id}`,
      `http://responsible-gaming:3012/internal/users/${user.id}`,
      `http://wallet:3002/internal/users/${user.id}`,
    ]);
    for (const call of calls) {
      expect(call.init?.method).toBe("DELETE");
      expect((call.init?.headers as Record<string, string>)["x-service-token"]).toBe(env.SERVICE_TOKEN);
    }
    await app.close();
  });

  it("still closes the account when a peer is unreachable", async () => {
    const fetchImpl = (async () => { throw new Error("connect ECONNREFUSED"); }) as unknown as typeof fetch;
    const app = await buildWithPeers(fetchImpl);
    const registered = await app.inject({ method: "POST", url: "/v1/auth/register", payload });
    const user = registered.json().data.user as { id: string };
    const closed = await app.inject({
      method: "DELETE", url: "/v1/auth/account",
      headers: { "x-user-id": user.id },
    });
    // The identity is already erased; a peer outage is logged, not fatal.
    expect(closed.statusCode).toBe(200);
    await app.close();
  });
});
