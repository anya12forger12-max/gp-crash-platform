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
  /** Exact verified token, so its expiry can be re-checked on a live socket. */
  token: string;
  /**
   * Live-session id from the access token. Auth deletes `session:<sid>` on
   * logout, password reset and suspension, so its absence means the token is
   * not revocable and cannot be accepted on a socket.
   */
  sessionId: string;
}

/** Redis-shaped seam for checking whether a token's session is still live. */
export interface SessionStore {
  get(key: string): Promise<string | null>;
}

/**
 * Fail-closed session-liveness check, mirroring the REST gateway.
 *
 * Verification already refuses sid-less tokens; here the liveness key must
 * match too. If the store is unreachable or unconfigured, the safe answer is
 * refusal -- a socket stays connected for hours, so an unchecked token would
 * survive logout for far longer than an HTTP request would.
 */
export async function sessionStillLive(
  store: SessionStore | undefined,
  identity: SocketIdentity,
): Promise<boolean> {
  if (!store) return false;
  try {
    return (await store.get(`session:${identity.sessionId}`)) === identity.userId;
  } catch {
    return false;
  }
}

/** Prefer the gateway's internal header; the upstream URL stays token-free. */
export function tokenFromGatewayHeader(headers: Record<string, unknown>): string | null {
  return extractToken(headers["x-gateway-token"]);
}

/**
 * Re-check everything that can expire or be revoked *after* a socket connects.
 *
 * A WebSocket outlives the 15-minute access token it was opened with. The
 * handshake check alone let a revoked or expired identity keep placing bets and
 * reading private rooms for hours. The signature cannot change after the
 * handshake, so re-checking the token's remaining lifetime plus the auth
 * service's session key is sufficient; both fail closed on an unreadable store
 * or a token with no usable `exp`.
 */
export async function identityStillAuthorized(
  store: SessionStore | undefined,
  identity: SocketIdentity,
): Promise<boolean> {
  const remaining = secondsUntilExpiry(identity.token);
  if (remaining === null || remaining <= 0) return false;
  return sessionStillLive(store, identity);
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

    // Tokens carry a singular `role` claim (see auth's mintAccessToken). Reading
    // a plural `roles` array meant every real token produced an empty role list
    // here, so any socket-side role check silently saw a player with no role.
    const role = typeof claims.role === "string" ? claims.role : null;
    const sid = claims.sid;
    if (!role || typeof sid !== "string" || sid.length === 0) {
      return { ok: false, reason: "invalid" };
    }

    return {
      ok: true,
      identity: {
        userId,
        username: typeof claims.username === "string" ? claims.username : undefined,
        roles: [role],
        sessionId: sid,
        token: raw,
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
