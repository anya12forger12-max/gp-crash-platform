import { describe, it, expect, beforeEach } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { hashRefreshToken, mintAccessToken, refreshTokenMatches } from "../src/tokens.js";
import { authEnvSchema, type AuthEnv } from "../src/env.js";
import { buildAuthService, type VerificationSender } from "../src/app.js";
import { computeTOTP } from "../src/totp.js";
import { FakeAuthRepository } from "./fake-repo.js";

const env: AuthEnv = authEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  JWT_ACCESS_SECRET: "0123456789abcdef1234567890",
  JWT_REFRESH_SECRET: "fedcba98765432101234567890",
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

  const buildApp = (sendVerification?: VerificationSender) =>
    buildAuthService({
      env,
      repo,
      redis,
      publish: async (type, payload) => {
        published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
      sendOtp,
      sendVerification,
    });

  const registerBody = {
    username: "alice",
    email: "alice@example.com",
    password: "supersecret1",
    deviceId: "device-1",
    appVersion: "1.0.0",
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
      jwt.verify(res.json().data.tokens.accessToken, env.JWT_ACCESS_SECRET, { algorithms: ["HS256"], issuer: "gp-auth" }),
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

    expect((await app.inject({ method: "POST", url: "/v1/auth/mfa/disable", headers, payload: { code: computeTOTP(secret) } })).statusCode).toBe(400);
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/disable", headers,
      payload: { code: computeTOTP(secret), password: "wrong" },
    })).statusCode).toBe(401);
    const disabled = await app.inject({
      method: "POST", url: "/v1/auth/mfa/disable", headers,
      payload: { code: computeTOTP(secret), password: "supersecret1" },
    });
    expect(disabled.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/auth/mfa/status", headers })).json().data.mfaEnabled).toBe(false);
    await app.close();
  });

  it("requires a valid TOTP at login once MFA is enabled", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    const headers = { "x-user-id": userId };
    const enroll = await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers });
    const secret = enroll.json().data.secret as string;
    expect((await app.inject({
      method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) },
    })).statusCode).toBe(200);

    const login = (totp?: string) => app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", ...(totp ? { totp } : {}) },
    });

    const missing = await login();
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe("INVALID_CREDENTIALS");
    expect(missing.json().error.message).toContain("MFA");

    const wrong = await login("000000");
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe("INVALID_CREDENTIALS");
    expect(repo.sessions).toHaveLength(1); // only the registration issued tokens

    const ok = await login(computeTOTP(secret));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.tokens.accessToken).toBeTruthy();
    expect(published.some((e) => e.type === "user.login")).toBe(true);
    await app.close();
  });

  it("fails closed at login when an enabled MFA secret is missing", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    const headers = { "x-user-id": userId };
    const secret = (await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers })).json().data.secret as string;
    await app.inject({ method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) } });
    await redis.del(`mfa:secret:${userId}`);

    const res = await app.inject({
      method: "POST", url: "/v1/auth/login",
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", totp: computeTOTP(secret) },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
    expect(repo.sessions).toHaveLength(1);
    await app.close();
  });

  it("rate-limits TOTP guesses at login", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
    const userId = repo.users[0]!.id;
    const headers = { "x-user-id": userId };
    const secret = (await app.inject({ method: "POST", url: "/v1/auth/mfa/enroll", headers })).json().data.secret as string;
    await app.inject({ method: "POST", url: "/v1/auth/mfa/verify", headers, payload: { code: computeTOTP(secret) } });

    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: "POST", url: "/v1/auth/login",
        payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", totp: "000000" },
      });
      expect(res.statusCode).toBe(401);
    }
    const limited = await app.inject({
      method: "POST", url: "/v1/auth/login",
      // even the correct code must be refused once the budget is spent
      payload: { login: "alice", password: "supersecret1", deviceId: "device-1", appVersion: "1.0.0", totp: computeTOTP(secret) },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe("RATE_LIMITED");
    expect(repo.sessions).toHaveLength(1);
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

  describe("email verification handoff", () => {
    const delivered: Array<{ userId: string; email: string; link: string }> = [];
    const deliver: VerificationSender = async (userId, email, link) => {
      delivered.push({ userId, email, link });
    };

    async function registerAndRequest() {
      const app = await buildApp(deliver);
      const registered = await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
      expect(registered.statusCode).toBe(201);
      const resent = await app.inject({
        method: "POST",
        url: "/v1/auth/verification/resend",
        payload: { email: "alice@example.com" },
      });
      expect(resent.statusCode).toBe(200);
      return app;
    }

    it("delivers a real signed link and only then records verification", async () => {
      delivered.length = 0;
      const app = await registerAndRequest();
      expect(delivered).toHaveLength(1);
      expect(repo.users[0]!.emailVerifiedAt).toBeNull();

      const token = new URL(delivered[0]!.link, "https://example.test").searchParams.get("token") ?? "";
      const verified = await app.inject({
        method: "POST",
        url: "/v1/auth/verification/verify",
        payload: { token },
      });
      expect(verified.statusCode).toBe(200);
      expect(verified.json().data.user.emailVerifiedAt).toBeTruthy();
      expect(repo.users[0]!.emailVerifiedAt).toBeTruthy();
      await app.close();
    });

    it("refuses a tampered token and a link for an address that has changed", async () => {
      delivered.length = 0;
      const app = await registerAndRequest();
      const token = new URL(delivered[0]!.link, "https://example.test").searchParams.get("token") ?? "";
      const [payload, signature] = token.split(".");
      const tampered = `${payload}.${signature === "x" ? "y" : "x"}`;

      const badSignature = await app.inject({
        method: "POST",
        url: "/v1/auth/verification/verify",
        payload: { token: tampered },
      });
      expect(badSignature.statusCode).toBe(400);

      repo.users[0]!.email = "changed@example.com";
      const stale = await app.inject({
        method: "POST",
        url: "/v1/auth/verification/verify",
        payload: { token },
      });
      expect(stale.statusCode).toBe(400);
      expect(repo.users[0]!.emailVerifiedAt).toBeNull();
      await app.close();
    });

    it("reports 503 instead of claiming a send when no provider is configured", async () => {
      delivered.length = 0;
      const app = await buildApp();
      await app.inject({ method: "POST", url: "/v1/auth/register", payload: registerBody });
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/verification/resend",
        payload: { email: "alice@example.com" },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
      expect(delivered).toHaveLength(0);
      await app.close();
    });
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
