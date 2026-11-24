/**
 * Player identity from a verified access token.
 *
 * Auth mints the account id in `sub` with `iss: gp-auth` and `type: access`;
 * it never mints a `userId` claim. Mirroring the gateway's checks here keeps a
 * refresh token or a foreign token signed with the same secret from being
 * replayed as an account id. `username` is optional in Auth's token, so the
 * stable account id is the fallback display name.
 */
export interface AccessIdentity {
  userId: string;
  username: string;
}

export const ACCESS_TOKEN_ISSUER = "gp-auth";

/** fast-jwt's issuer check, applied by @fastify/jwt at verification time. */
export const ACCESS_TOKEN_VERIFY_OPTIONS = { allowedIss: ACCESS_TOKEN_ISSUER } as const;

export function accessIdentity(claims: unknown): AccessIdentity | null {
  if (!claims || typeof claims !== "object") return null;
  const c = claims as Record<string, unknown>;
  if (c.iss !== ACCESS_TOKEN_ISSUER || c.type !== "access") return null;
  if (typeof c.sub !== "string" || c.sub.length === 0) return null;
  // These game schemas store usernames in varchar(32). Auth's access token
  // carries no `username` claim, so the UUID fallback was 36 chars and every
  // write failed at the database. The first 32 chars of a UUID stay unique.
  const raw = typeof c.username === "string" && c.username.length > 0 ? c.username : c.sub;
  const username = raw.length > 32 ? raw.slice(0, 32) : raw;
  return { userId: c.sub, username };
}
