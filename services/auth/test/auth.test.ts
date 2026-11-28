import { describe, it, expect, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { hashRefreshToken, mintAccessToken, refreshTokenMatches } from "../src/tokens.js";
import { computeTOTP } from "../src/totp.js";
import { authEnvSchema, type AuthEnv } from "../src/env.js";
import { buildAuthService } from "../src/app.js";
import { FakeAuthRepository } from "./fake-repo.js";

const env: AuthEnv = authEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  JWT_ACCESS_SECRET: "0123456789abcdef1234567890",
  JWT_REFRESH_SECRET: "fedcba98765432101234567890",
  OTP_HASH_KEY: "test-otp-hmac-key-0123456789",
});

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

describe("auth-service", () => {
  let repo: FakeAuthRepository;
  let redis: TypeRedis;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;
  let otpCodes: string[];

  const sendOtp = async (_userId: string, code: string) => {
    otpCodes.push(code);
  };

  beforeEach(async () => {
    repo = new FakeAuthRepository();
    redis = makeRedis();
    await redis.flushall();
    published = [];
    otpCodes = [];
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

  const registerBody = {
    username: "alice",
    email: "alice@example.com",
    password: "supersecret1",
    deviceId: "device-1",
    appVersion: "1.0.0",
  };

  const loginBody = {
    login: "alice",
    password: "supersecret1",
    deviceId: "device-1",
    appVersion: "1.0.0",
  };

  /** Enroll TOTP for a user through the public routes and return the secret. */
  const enableMfa = async (app: FastifyInstance, userId: string): Promise<string> => {
    const enroll = await app.inject({
      method: "POST",
      url: "/v1/auth/mfa/enroll",
      headers: { "x-user-id": userId },
      payload: { password: registerBody.password },
    });
    expect(enroll.statusCode).toBe(200);
    const secret = enroll.json().data.secret as string;
    const verify = await app.inject({
      method: "POST",
      url: "/v1/auth/mfa/verify",
      headers: { "x-user-id": userId },
      payload: { code: computeTOTP(secret) },
    });
    expect(verify.statusCode).toBe(200);
    return secret;
  };

  const wrongCode = (secret: string): string => (computeTOTP(secret) === "000000" ? "111111" : "000000");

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
    const claims = jwt.decode(body.data.tokens.refreshToken) as { sid?: string; familyId?: string };
    // familyId is the stable sessions row id; sid identifies just this rotation.
    expect(claims.familyId).toBe(repo.sessions[0]!.id);
    expect(claims.sid).toBeTruthy();
    expect(claims.sid).not.toBe(claims.familyId);
    expect(await redis.get(`session:${claims.familyId}`)).toBe(body.data.user.id);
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
    }) as { type?: string; sub?: string };
    expect(verified.type).toBe("access");

    // each token belongs to its own secret, in both directions
    expect(() => jwt.verify(accessToken, env.JWT_REFRESH_SECRET, { algorithms: ["HS256"] })).toThrow();
    expect(() =>
      jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, { algorithms: ["HS256"], issuer: "gp-auth" }),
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

  it("rejects MFA disable without a code and leaves MFA enabled", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    await enableMfa(app, headers["x-user-id"]);

    const res = await app.inject({ method: "POST", url: "/v1/auth/mfa/disable", headers, payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    const status = await app.inject({ method: "GET", url: "/v1/auth/mfa/status", headers });
    expect(status.json().data.mfaEnabled).toBe(true);
    await app.close();
  });

  it("rejects MFA disable with a wrong code and leaves MFA enabled", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    const secret = await enableMfa(app, headers["x-user-id"]);

    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/mfa/disable",
      headers,
      payload: { code: wrongCode(secret) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("INVALID_OTP");
    const status = await app.inject({ method: "GET", url: "/v1/auth/mfa/status", headers });
    expect(status.json().data.mfaEnabled).toBe(true);
    await app.close();
  });

  it("disables MFA with the current code, after which login needs no code", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    const secret = await enableMfa(app, headers["x-user-id"]);

    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/mfa/disable",
      headers,
      payload: { code: computeTOTP(secret) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.mfaEnabled).toBe(false);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: loginBody });
    expect(login.statusCode).toBe(200);
    await app.close();
  });

  it("rejects login with MFA enabled but no code", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    await enableMfa(app, repo.users[0]!.id);

    const res = await app.inject({ method: "POST", url: "/v1/auth/login", payload: loginBody });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("MFA_REQUIRED");
    expect(res.json().data).toBeUndefined();
    await app.close();
  });

  it("rejects login with MFA enabled but a wrong code", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const secret = await enableMfa(app, repo.users[0]!.id);

    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { ...loginBody, code: wrongCode(secret) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("MFA_REQUIRED");
    await app.close();
  });

  it("logs in with a correct TOTP code when MFA is enabled", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const secret = await enableMfa(app, repo.users[0]!.id);

    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { ...loginBody, code: computeTOTP(secret) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.tokens.accessToken).toBeTruthy();
    expect(res.json().data.tokens.refreshToken).toBeTruthy();
    await app.close();
  });

  it("requires password step-up before generating an MFA secret", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    const missing = await app.inject({
      method: "POST", url: "/v1/auth/mfa/enroll", headers, payload: {},
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe("INVALID_CREDENTIALS");
    const wrong = await app.inject({
      method: "POST", url: "/v1/auth/mfa/enroll", headers, payload: { password: "not-the-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(await redis.get(`mfa:pending:${headers["x-user-id"]}`)).toBeNull();

    const ok = await app.inject({
      method: "POST", url: "/v1/auth/mfa/enroll", headers, payload: { password: registerBody.password },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.secret).toBeTruthy();
    await app.close();
  });

  it("rate limits MFA verification attempts", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const enroll = await app.inject({
      method: "POST",
      url: "/v1/auth/mfa/enroll",
      headers: { "x-user-id": repo.users[0]!.id },
      payload: { password: registerBody.password },
    });
    const secret = enroll.json().data.secret as string;

    let limited: Awaited<ReturnType<typeof app.inject>> | undefined;
    for (let i = 0; i < 6; i++) {
      limited = await app.inject({
        method: "POST",
        url: "/v1/auth/mfa/verify",
        headers: { "x-user-id": repo.users[0]!.id },
        payload: { code: wrongCode(secret) },
      });
    }
    expect(limited!.statusCode).toBe(429);
    expect(limited!.json().error.code).toBe("RATE_LIMITED");
    expect(limited!.headers["retry-after"]).toBeTruthy();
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
      jwt.verify(res.json().data.tokens.accessToken, env.JWT_ACCESS_SECRET, { algorithms: ["HS256"], issuer: "gp-auth" }),
    ).not.toThrow();
    expect(oldSession.refreshTokenHash).not.toBe(oldHash);
    // old token no longer usable
    const again = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(again.statusCode).toBe(401);
    await app.close();
  });

  it("detects refresh reuse and revokes the whole family, invalidating the new token", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: loginBody });
    const oldRefresh = login.json().data.tokens.refreshToken;
    const oldClaims = jwt.decode(oldRefresh) as { sid?: string; familyId?: string };
    const familyId = oldClaims.familyId!;
    // register and login each create a session; the login refresh belongs to the latter
    expect(repo.sessions.some((s) => s.id === familyId)).toBe(true);

    const rotated = await app.inject({
      method: "POST",
      url: "/v1/auth/refresh",
      payload: { refreshToken: oldRefresh },
    });
    expect(rotated.statusCode).toBe(200);
    const newRefresh = rotated.json().data.tokens.refreshToken;
    const newClaims = jwt.decode(newRefresh) as { sid?: string; familyId?: string };
    // same family, distinct per-rotation sid
    expect(newClaims.familyId).toBe(familyId);
    expect(newClaims.sid).not.toBe(oldClaims.sid);
    expect(await redis.get(`family:${familyId}:previous`)).toBe(hashRefreshToken(oldRefresh));

    // The stolen (already consumed) token is replayed after the legitimate
    // rotation: that must kill the family rather than just return 401.
    const replay = await app.inject({
      method: "POST",
      url: "/v1/auth/refresh",
      payload: { refreshToken: oldRefresh },
    });
    expect(replay.statusCode).toBe(401);
    expect(repo.sessions.find((s) => s.id === familyId)!.revoked).toBe(true);
    expect(await redis.get(`session:${familyId}`)).toBeNull();

    // the token issued by the previous rotation is now unusable too
    const useNew = await app.inject({
      method: "POST",
      url: "/v1/auth/refresh",
      payload: { refreshToken: newRefresh },
    });
    expect(useNew.statusCode).toBe(401);
    await app.close();
  });

  it("refuses to refresh a session after the account is suspended", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: loginBody });
    const oldRefresh = login.json().data.tokens.refreshToken;
    const familyId = (jwt.decode(oldRefresh) as { familyId: string }).familyId;

    const suspended = await app.inject({
      method: "PATCH",
      url: `/internal/users/${repo.users[0]!.id}/status`,
      headers: { "x-service-token": env.SERVICE_TOKEN },
      payload: { status: "suspended" },
    });
    expect(suspended.statusCode).toBe(200);

    const res = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(res.statusCode).toBe(401);
    expect(res.json().data).toBeUndefined();
    expect(await redis.get(`session:${familyId}`)).toBeNull();
    await app.close();
  });

  it("does not resurrect a liveness key when suspension lands mid-refresh", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: loginBody });
    const oldRefresh = login.json().data.tokens.refreshToken;
    const familyId = (jwt.decode(oldRefresh) as { familyId: string }).familyId;
    const original = repo.rotateSessionIfActive.bind(repo);
    repo.rotateSessionIfActive = async (id, hash, expiresAt) => {
      // The admin revocation commits after the DB rotate succeeded but before
      // this request rewrites the Redis liveness marker.
      await redis.set(`session:revoked:${familyId}`, "1", "PX", env.REFRESH_TOKEN_TTL_MS);
      await repo.revokeAllSessions(repo.users[0]!.id);
      await redis.del(`session:${familyId}`);
      await repo.rotateSession(id, hash, expiresAt);
      return true;
    };
    const res = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: oldRefresh } });
    expect(res.statusCode).toBe(401);
    expect(await redis.get(`session:${familyId}`)).toBeNull();
    repo.rotateSessionIfActive = original;
    await app.close();
  });

  it("rejects authenticated actions for a suspended account", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const headers = { "x-user-id": repo.users[0]!.id };
    await repo.updateStatus(repo.users[0]!.id, "suspended");
    const res = await app.inject({ method: "GET", url: "/v1/auth/me", headers });
    expect(res.statusCode).toBe(401);
    const change = await app.inject({
      method: "POST", url: "/v1/auth/password/change", headers,
      payload: { currentPassword: "supersecret1", newPassword: "password123" },
    });
    expect(change.statusCode).toBe(401);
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

  it("revokes all sessions and publishes session.revoked on an authenticated password change", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const sid = repo.sessions[0]!.id;
    expect(await redis.get(`session:${sid}`)).toBe(repo.users[0]!.id);

    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/password/change",
      headers: { "x-user-id": repo.users[0]!.id },
      payload: { currentPassword: "supersecret1", newPassword: "newpassword1" },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.sessions[0]!.revoked).toBe(true);
    expect(await redis.get(`session:${sid}`)).toBeNull();
    expect(await redis.get(`session:revoked:${sid}`)).not.toBeNull();
    expect(published).toContainEqual({ type: "session.revoked", payload: { userId: repo.users[0]!.id } });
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
    const otp = otpCodes[0]!;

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

  it("clears MFA enrollment on a successful password reset", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    await enableMfa(app, userId);
    expect((await app.inject({
      method: "GET", url: "/v1/auth/mfa/status", headers: { "x-user-id": userId },
    })).json().data.mfaEnabled).toBe(true);

    await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    const reset = await app.inject({
      method: "POST", url: "/v1/auth/password/reset",
      payload: { login: "alice", otp: otpCodes[0]!, newPassword: "password123" },
    });
    expect(reset.statusCode).toBe(200);
    expect(await redis.get(`mfa:enabled:${userId}`)).toBeNull();
    expect(await redis.get(`mfa:secret:${userId}`)).toBeNull();
    expect((await app.inject({
      method: "GET", url: "/v1/auth/mfa/status", headers: { "x-user-id": userId },
    })).json().data.mfaEnabled).toBe(false);
    // the recovered owner can log in with the new password alone
    const login = await app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { ...loginBody, password: "password123" },
    });
    expect(login.statusCode).toBe(200);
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

  it("does not reveal whether an account exists at password reset", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const unknown = await app.inject({
      method: "POST", url: "/v1/auth/password/reset",
      payload: { login: "nobody", otp: "123456", newPassword: "password123" },
    });
    const knownWithoutReset = await app.inject({
      method: "POST", url: "/v1/auth/password/reset",
      payload: { login: "alice", otp: "123456", newPassword: "password123" },
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error).toEqual(knownWithoutReset.json().error);
    expect(unknown.json().error.code).toBe("INVALID_OTP");
    await app.close();
  });

  it("claims the forgot cooldown for unknown logins and hashes the key", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "nobody" } });
    const hashed = createHash("sha256").update("nobody").digest("hex");
    expect(await redis.get(`otp:ratelimit:${hashed}`)).toBe("1");

    await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    await app.inject({ method: "POST", url: "/v1/auth/password/forgot", payload: { login: "alice" } });
    expect(repo.resets).toHaveLength(1);
    expect(otpCodes).toHaveLength(1);
    await app.close();
  });

  it("echoes the request id in error envelopes", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/v1/auth/login",
      headers: { "x-request-id": "trace-me" },
      payload: { ...loginBody, password: "wrong" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().request_id).toBe("trace-me");
    expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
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
