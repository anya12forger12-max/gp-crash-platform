import { createHmac, timingSafeEqual } from "node:crypto";
import { safeEqual } from "@gp/shared-types";

/**
 * Verified identity for a bridge socket.
 *
 * `userId` is always derived from a verified credential: the `sub` of a platform
 * access token, or an explicit identity asserted by a caller that proved the
 * internal service token. It is never copied from `x-user-id` / `xUserId`.
 */
export interface BridgeIdentity {
  userId: string;
  service?: boolean;
}

export const ACCESS_TOKEN_ISSUER = "gp-auth";
const DEFAULT_CORS_ORIGINS = ["https://localhost", "http://localhost", "http://localhost:5173"];

/** Read the legacy `?cert=` frame, accepting both a raw token and `cert=<token>`. */
export const parseAviatorCert = (query: unknown): string | null => {
  if (!query || typeof query !== "object") return null;
  const raw = (query as Record<string, unknown>).cert ?? (query as Record<string, unknown>).token;
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const params = new URLSearchParams(raw);
    return params.get("cert") ?? params.get("token") ?? raw;
  } catch {
    return null;
  }
};

function decodeSegment(segment: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * Verify an Aviator cert with the same contract as the REST gateway and the
 * realtime socket: HS256, `iss: gp-auth`, `type: access`, a live `exp`, and the
 * account id in `sub`. The old "cert-<anything>" and "any long string" paths
 * accepted forged identities, so they are gone.
 *
 * Verification is local and dependency-free (HS256 only); no network call is
 * made and no unverified claim is used as an identity.
 */
export const verifyAviatorToken = (
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): BridgeIdentity | null => {
  if (typeof token !== "string" || typeof secret !== "string" || secret.length === 0) return null;
  const raw = token.startsWith("Bearer ") ? token.slice("Bearer ".length).trim() : token;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const headerBytes = decodeSegment(headerPart);
  const payloadBytes = decodeSegment(payloadPart);
  const signature = decodeSegment(signaturePart);
  if (!headerBytes || !payloadBytes || !signature) return null;

  let header: unknown;
  let claims: unknown;
  try {
    header = JSON.parse(headerBytes.toString("utf8"));
    claims = JSON.parse(payloadBytes.toString("utf8"));
  } catch {
    return null;
  }
  if (!header || typeof header !== "object" || (header as { alg?: unknown }).alg !== "HS256") return null;
  if (!claims || typeof claims !== "object") return null;

  const expected = createHmac("sha256", secret).update(`${headerPart}.${payloadPart}`).digest();
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;

  const c = claims as Record<string, unknown>;
  if (c.iss !== ACCESS_TOKEN_ISSUER || c.type !== "access") return null;
  if (typeof c.exp !== "number" || !Number.isFinite(c.exp) || c.exp <= nowSeconds) return null;
  if (typeof c.sub !== "string" || c.sub.length === 0) return null;
  return { userId: c.sub };
};

/** Internal service credential: constant-time, and only from a trusted header/auth field. */
export const verifyServiceCredential = (token: unknown, expected: string | undefined): boolean => {
  if (!expected || typeof token !== "string" || token.length === 0) return false;
  return safeEqual(token, expected);
};

/** Parse the configured SPA allowlist. A wildcard is never a valid SPA origin. */
export const parseCorsOrigins = (value: string | string[] | undefined): string[] => {
  const raw = Array.isArray(value)
    ? value
    : (value ?? process.env.CORS_ORIGIN ?? DEFAULT_CORS_ORIGINS.join(",")).split(",");
  const origins = [
    ...new Set(
      raw
        .flatMap((part) => part.split(","))
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && part !== "*"),
    ),
  ];
  return origins.length > 0 ? origins : [...DEFAULT_CORS_ORIGINS];
};
