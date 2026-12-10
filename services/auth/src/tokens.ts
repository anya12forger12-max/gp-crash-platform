import jwt from "jsonwebtoken";
import { safeEqualHex, JWT_AUDIENCE, JWT_ISSUER } from "@gp/shared-types";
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
  aud: string;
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
  sessionId?: string,
): string {
  // No `notBefore`. jsonwebtoken treats a numeric notBefore as a DELTA IN
  // SECONDS from iat, and passing Date.now() (milliseconds) here once produced
  // nbf = iat + ~1.79e12 -- a not-before roughly 58,000 years out -- so every
  // RFC-compliant verifier (the gateway's request auth, realtime's handshake)
  // refused each freshly minted token as "not yet valid" while this suite
  // stayed green, because it only ever decoded. iat already states when the
  // token starts being valid.
  // The audience rides on the payload: jsonwebtoken rejects sign calls that
  // set both, so the claim and the verify-time `audience` option are the split.
  return jwt.sign(
    { type: ACCESS_TOKEN_TYPE, aud: JWT_AUDIENCE, role, deviceId, ...(sessionId ? { [SESSION_ID_CLAIM]: sessionId } : {}) },
    secret,
    { algorithm: "HS256", subject: userId, issuer: JWT_ISSUER, expiresIn: Math.floor(ttlMs / 1000) },
  );
}

/**
 * Mint the refresh/access pair.
 *
 * Two secrets, not one: the platform verifies refresh tokens with
 * JWT_REFRESH_SECRET and access tokens with JWT_ACCESS_SECRET (the gateway's
 * request auth, realtime's handshake). The pair used to take a single `secret`
 * and sign both tokens with it, and both callers passed JWT_REFRESH_SECRET --
 * so every access token auth issued failed its signature at every consumer
 * outside auth, while auth's own tests stayed green by decoding tokens and
 * never checking which secret had signed what. The split makes the call site
 * state the convention instead of inheriting a default that is wrong outside
 * this service.
 */
export function mintRefreshTokenPair(
  accessSecret: string,
  refreshSecret: string,
  userId: string,
  deviceId: string | null,
  role: string,
  ttlMs: number,
  accessTtlMs: number,
  sessionIdOverride?: string,
): { refreshToken: string; sessionId: string; accessToken: string; accessTokenExpiresInMs: number } {
  const sessionId = sessionIdOverride ?? newUuid();
  // A fresh jti on every mint guarantees rotation actually changes the token.
  // Without it, re-minting within the same second with the same session id and
  // device produced a byte-identical token, so the "rotated" hash in the DB was
  // unchanged and a stolen refresh token stayed valid indefinitely.
  const refreshToken = jwt.sign(
    { type: REFRESH_TOKEN_TYPE, aud: JWT_AUDIENCE, [SESSION_ID_CLAIM]: sessionId, role, deviceId, jti: newUuid() },
    refreshSecret,
    { algorithm: "HS256", subject: userId, issuer: JWT_ISSUER, expiresIn: Math.floor(ttlMs / 1000) },
  );
  // The access token carries the same session id as the refresh token so the
  // gateway can forward it as X-Session-Id. Without it, `/v1/auth/logout` saw no
  // session and revoked *every* device of the player instead of the current one.
  const accessToken = mintAccessToken(accessSecret, userId, role, deviceId, accessTtlMs, sessionId);
  return { refreshToken, sessionId, accessToken, accessTokenExpiresInMs: accessTtlMs };
}

export type RefreshVerifyResult =
  | { ok: true; userId: string; sessionId: string; role: string; deviceId: string | null }
  | { ok: false };

/** Verify a refresh token; returns its claims when structurally valid (revocation checked by the DB layer). */
export function verifyRefreshToken(secret: string, token: string): RefreshVerifyResult {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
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

/**
 * Whether a client-supplied refresh token hashes to the stored value.
 *
 * The comparison is `safeEqualHex`, i.e. `crypto.timingSafeEqual`.
 *
 * The previous version hashed `candidate + storedHash` and `storedHash +
 * candidate` and compared the two results with `===`, which is a *regular*
 * string comparison that returns on the first differing character. The
 * concatenation trick is a common folk attempt at a constant-time compare, and
 * it does not work: the timing signal lives in the `===`, not in what is being
 * compared. So the function's own comment claimed timing safety it did not have,
 * on the one credential an attacker would try to recover byte by byte.
 *
 * Both operands are SHA-256 hex digests, so they are always the same length and
 * `safeEqualHex`'s length check is belt and braces rather than load-bearing.
 */
export function refreshTokenMatches(raw: string, storedHash: string): boolean {
  if (typeof raw !== "string" || raw.length === 0) return false;
  return safeEqualHex(createHash("sha256").update(raw).digest("hex"), storedHash);
}