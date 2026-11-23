import jwt from "jsonwebtoken";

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
  /**
   * Live-session id from the access token. Auth deletes `session:<sid>` on
   * logout, password reset and suspension, so its absence means a signed but
   * revoked token. Pre-`sid` tokens are accepted for rolling compatibility.
   */
  sessionId?: string;
}

/** Redis-shaped seam for checking whether a token's session is still live. */
export interface SessionStore {
  get(key: string): Promise<string | null>;
}

/**
 * Fail-closed session-liveness check, mirroring the REST gateway.
 *
 * A token without `sid` predates revocation support and stays valid for rolling
 * deployments. A token *with* `sid` must find a matching `session:<sid>` value;
 * if the store is unreachable or unconfigured, the safe answer is refusal.
 */
export async function sessionStillLive(
  store: SessionStore | undefined,
  identity: SocketIdentity,
): Promise<boolean> {
  if (!identity.sessionId) return true;
  if (!store) return false;
  try {
    return (await store.get(`session:${identity.sessionId}`)) === identity.userId;
  } catch {
    return false;
  }
}

export type VerifyResult =
  | { ok: true; identity: SocketIdentity }
  | { ok: false; reason: "missing" | "expired" | "invalid" };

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
      // explicit clock tolerance so a slightly-skewed node is not locked out
      clockTolerance: 5,
      // A refresh token signed with the same secret must not open a socket.
      // Auth mints access and refresh pairs from one configured secret pair,
      // so the type/issuer claims are the only discriminator available here.
      issuer: "gp-auth",
    });
    if (typeof decoded === "string") return { ok: false, reason: "invalid" };

    const claims = decoded as jwt.JwtPayload;
    if (claims.type !== "access") return { ok: false, reason: "invalid" };
    // an expired token is its own outcome so the client knows to refresh and
    // re-handshake rather than retrying with a dead token forever
    if (typeof claims.exp === "number" && claims.exp <= nowSeconds) {
      return { ok: false, reason: "expired" };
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
        sessionId: typeof claims.sid === "string" && claims.sid.length > 0 ? claims.sid : undefined,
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
