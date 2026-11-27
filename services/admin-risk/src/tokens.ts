import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import {
  ADMIN_ROLES,
  ADMIN_TOKEN_ISSUER,
  ADMIN_TOKEN_TYPE,
  isAdminRole,
  type AdminRole,
} from "@gp/shared-types";

export { ADMIN_ROLES, ADMIN_TOKEN_TYPE };
export type { AdminRole };
export type { AdminTokenClaims } from "@gp/shared-types";

export interface AdminTokenPayload {
  adminId: string;
  role: AdminRole;
  /** X-Forwarded-For client IP (first hop). */
  ip: string;
  userAgent: string;
  /** Session id; lets logout revoke a still-unexpired token server-side. */
  jti?: string;
}

function bindingFingerprint(ip: string, userAgent: string): string {
  return createHash("sha256").update(`${ip}\0${userAgent}`).digest("hex");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i]! ^ bb[i]!;
  return diff === 0;
}

/**
 * Mint a 15-minute admin access JWT. The token carries a fingerprint of the
 * client IP (X-Forwarded-For, first hop) + User-Agent so that a replayed token
 * from a different IP/browser is rejected (01_ARCHITECTURE / OPENCODE_ADMIN
 * prompt: admin sessions are bound to the client endpoint).
 */
export function mintAdminToken(secret: string, payload: AdminTokenPayload, ttlMs: number, now = Date.now()): string {
  void now;
  return jwt.sign(
    { type: ADMIN_TOKEN_TYPE, role: payload.role, fp: bindingFingerprint(payload.ip, payload.userAgent), ...(payload.jti ? { jti: payload.jti } : {}) },
    secret,
    { algorithm: "HS256", subject: payload.adminId, issuer: ADMIN_TOKEN_ISSUER, expiresIn: Math.floor(ttlMs / 1000) },
  );
}

export type AdminVerifyResult =
  | { ok: true; adminId: string; role: AdminRole; jti?: string }
  | { ok: false; reason: string };

export function verifyAdminToken(
  secret: string,
  token: string,
  clientIp: string,
  userAgent: string,
): AdminVerifyResult {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: ADMIN_TOKEN_ISSUER });
    if (typeof decoded === "string" || decoded.type !== ADMIN_TOKEN_TYPE) return { ok: false, reason: "invalid token type" };
    const { sub, role, fp, jti } = decoded as { sub?: unknown; role?: unknown; fp?: unknown; jti?: unknown };
    if (typeof sub !== "string" || typeof role !== "string" || typeof fp !== "string") {
      return { ok: false, reason: "malformed token claims" };
    }
    if (!isAdminRole(role)) return { ok: false, reason: "unsupported role" };
    const current = bindingFingerprint(clientIp, userAgent);
    if (!timingSafeEqualHex(current, fp)) return { ok: false, reason: "session binding mismatch (ip/user-agent)" };
    return { ok: true, adminId: sub, role, ...(typeof jti === "string" ? { jti } : {}) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "invalid token" };
  }
}