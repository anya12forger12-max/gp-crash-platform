import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { newUuid } from "./crypto.js";

export const ACCESS_TOKEN_TYPE = "access";
export const REFRESH_TOKEN_TYPE = "refresh";
export const SESSION_ID_CLAIM = "sid";

export interface AccessTokenClaims {
  sub: string;
  role: string;
  deviceId: string | null;
  type: typeof ACCESS_TOKEN_TYPE;
  iat: number;
  exp: number;
}

export interface MintedTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresInMs: number;
}

export function mintAccessToken(
  secret: string,
  userId: string,
  role: string,
  deviceId: string | null,
  ttlMs: number,
  now: number,
): string {
  return jwt.sign(
    { type: ACCESS_TOKEN_TYPE, role, deviceId },
    secret,
    { algorithm: "HS256", subject: userId, issuer: "gp-auth", expiresIn: Math.floor(ttlMs / 1000), notBefore: now },
  );
}

export function mintRefreshTokenPair(
  secret: string,
  userId: string,
  deviceId: string | null,
  role: string,
  ttlMs: number,
  accessTtlMs: number,
  now: number,
  sessionIdOverride?: string,
): { refreshToken: string; sessionId: string; accessToken: string; accessTokenExpiresInMs: number } {
  const sessionId = sessionIdOverride ?? newUuid();
  const refreshToken = jwt.sign(
    { type: REFRESH_TOKEN_TYPE, [SESSION_ID_CLAIM]: sessionId, role, deviceId },
    secret,
    { algorithm: "HS256", subject: userId, issuer: "gp-auth", expiresIn: Math.floor(ttlMs / 1000) },
  );
  const accessToken = mintAccessToken(secret, userId, role, deviceId, accessTtlMs, now);
  return { refreshToken, sessionId, accessToken, accessTokenExpiresInMs: accessTtlMs };
}

export type RefreshVerifyResult =
  | { ok: true; userId: string; sessionId: string; role: string; deviceId: string | null }
  | { ok: false };

/** Verify a refresh token; returns its claims when structurally valid (revocation checked by the DB layer). */
export function verifyRefreshToken(secret: string, token: string): RefreshVerifyResult {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: "gp-auth" });
    if (typeof decoded === "string" || decoded.type !== REFRESH_TOKEN_TYPE) return { ok: false };
    const { sub, sid } = decoded as { sub?: unknown; sid?: unknown; role?: unknown; deviceId?: unknown };
    if (typeof sub !== "string" || typeof sid !== "string") return { ok: false };
    return {
      ok: true,
      userId: sub,
      sessionId: sid,
      role: typeof decoded.role === "string" ? decoded.role : "player",
      deviceId: typeof decoded.deviceId === "string" ? decoded.deviceId : null,
    };
  } catch {
    return { ok: false };
  }
}

/** SHA-256 of a raw refresh token, stored in sessions.refresh_token_hash (never the raw token). */
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Client-supplied refresh token is compared to the stored hash via timing-safe equality. */
export function refreshTokenMatches(raw: string, storedHash: string): boolean {
  const candidate = createHash("sha256").update(raw).digest("hex");
  return candidate.length === storedHash.length && createHash("sha256").update(candidate + storedHash).digest("hex") === createHash("sha256").update(storedHash + candidate).digest("hex");
}