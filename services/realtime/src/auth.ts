import jwt from "jsonwebtoken";
import { JWT_AUDIENCE, JWT_ISSUER } from "@gp/shared-types";

/**
 * Handshake token verification.
 *
 * The spec requires `wss://<host>/ws?token=<JWT>` validated on handshake and the
 * socket bound to a userId. The signature and algorithm allowlist match the REST
 * gateway's so a token that is rejected there is rejected here too, rather than
 * this path quietly becoming a weaker door into the platform.
 */

export interface SocketIdentity {
  userId: string;
  username?: string;
  roles: string[];
  /** access-token session id, used to reject sockets opened after revocation */
  sessionId?: string;
}

export type VerifyResult =
  | { ok: true; identity: SocketIdentity }
  | { ok: false; reason: "missing" | "expired" | "invalid" };

/** A gateway-to-realtime hop carries the JWT in an internal header, not the URL. */
export function tokenFromSubprotocol(header: unknown): string | null {
  if (typeof header !== "string") return null;
  for (const part of header.split(",")) {
    const value = part.trim();
    const match = /^(?:bearer|jwt)\.(.+)$/i.exec(value);
    if (match) return match[1] ?? null;
  }
  return null;
}

/** Prefer the gateway's internal header; the URL stays token-free on that hop. */
export function tokenFromGatewayHeader(headers: Record<string, unknown>): string | null {
  return extractToken(headers["x-gateway-token"]);
}

function extractToken(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  // tolerate a bearer prefix so the same value works in a query param
  return raw.startsWith("Bearer ") ? raw.slice("Bearer ".length).trim() : raw;
}

export function verifyHandshakeToken(
  token: unknown,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): VerifyResult {
  const raw = extractToken(token);
  if (!raw) return { ok: false, reason: "missing" };

  try {
    const decoded = jwt.verify(raw, secret, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      // explicit clock tolerance so a slightly-skewed node is not locked out
      clockTolerance: 5,
    });
    if (typeof decoded === "string") return { ok: false, reason: "invalid" };

    const claims = decoded as jwt.JwtPayload;
    // an expired token is its own outcome so the client knows to refresh and
    // re-handshake rather than retrying with a dead token forever
    if (typeof claims.exp === "number" && claims.exp <= nowSeconds) {
      return { ok: false, reason: "expired" };
    }

    // Signature alone is not enough: a refresh token signed with a different
    // secret is already isolated, but a token minted for another issuer/type
    // with the access secret must not become a socket credential either.
    if (claims.iss !== JWT_ISSUER || claims.type !== "access") {
      return { ok: false, reason: "invalid" };
    }

    const userId = claims.sub;
    if (typeof userId !== "string" || userId.length === 0) {
      return { ok: false, reason: "invalid" };
    }

    const roles = Array.isArray(claims.roles)
      ? claims.roles.filter((r): r is string => typeof r === "string")
      : [];

    return {
      ok: true,
      identity: {
        userId,
        username: typeof claims.username === "string" ? claims.username : undefined,
        roles,
        sessionId: typeof claims.sid === "string" ? claims.sid : undefined,
      },
    };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) return { ok: false, reason: "expired" };
    return { ok: false, reason: "invalid" };
  }
}

/** How long a token is still good for, in seconds. Used to schedule re-auth. */
export function secondsUntilExpiry(token: string): number | null {
  try {
    const decoded = jwt.decode(token) as jwt.JwtPayload | null;
    if (!decoded || typeof decoded.exp !== "number") return null;
    return Math.max(0, decoded.exp - Math.floor(Date.now() / 1000));
  } catch {
    return null;
  }
}
