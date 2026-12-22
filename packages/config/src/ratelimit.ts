import type { Redis } from "ioredis";

export interface RateLimitDecision {
  /** True when the request may proceed. */
  allowed: boolean;
  /** When !allowed — how long (ms) the client must wait (Retry-After). */
  retryAfterMs: number;
}

export const RATELIMIT_PREFIX = "ratelimit:";

/**
 * Fixed-window rate limiting, always keyed by caller address as well as
 * identity: `ratelimit:{userId}:{ip}` for authed, `ratelimit:{ip}` for anonymous.
 * A user-only key let anyone holding a stolen token spend the victim's entire
 * allowance from another address and lock them out of every route, including
 * withdrawals. Including the address bounds that denial of service to the
 * source of the abuse; a legitimate user on another network keeps their own
 * budget. Window: TTL on the key (set on first hit) — cooldown resets with it.
 * Atomic INCR + EXPIRE via Redis; count=1 first sets the window TTL.
 *
 * Fail-closed: if Redis is unreachable, return `allowed: false` so the
 * service denies the request (429) instead of waving it through. A service
 * that fails open silently disables rate limiting on every Redis outage.
 *
 * @param label optional caller label for observability/metrics
 */
/**
 * Atomically claim one fixed-window hit, guarantee an expiry, and return the
 * remaining window. `PEXPIRE` runs on first hit and self-heals a pre-existing
 * no-TTL key; it is never called on an already-running window, so fixed-window
 * TTLs do not slide. Returning `PTTL` avoids a second race with expiry.
 */
const RATE_LIMIT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if count == 1 or ttl < 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = redis.call("PTTL", KEYS[1])
end
return { count, ttl }
`;

export async function checkRateLimit(
  redis: Redis,
  keyUser: string | null,
  ip: string,
  maxRequests: number,
  windowMs: number,
  label?: string,
): Promise<RateLimitDecision> {
  // Both halves are part of the identity: the same user on a different network
  // must not inherit a budget exhausted by a stolen token, and two different
  // users behind one NAT must not share a budget either.
  const id = keyUser ? `${keyUser}:${ip}` : ip;
  // The label namespaces the counter per service. Without it every service
  // shares one budget for the same client, so a player using three services
  // burns three times the intended allowance and one noisy service starves
  // the others. An unlabelled call keeps the original key shape.
  const key = label ? `${RATELIMIT_PREFIX}${label}:${id}` : `${RATELIMIT_PREFIX}${id}`;

  try {
    const result = (await redis.eval(RATE_LIMIT_SCRIPT, 1, key, String(windowMs))) as [number, number];
    const count = Number(result[0]);
    if (count > maxRequests) {
      const ttl = Number(result[1]);
      return { allowed: false, retryAfterMs: ttl > 0 ? ttl : windowMs };
    }
    return { allowed: true, retryAfterMs: 0 };
  } catch {
    return { allowed: false, retryAfterMs: windowMs };
  }
}
