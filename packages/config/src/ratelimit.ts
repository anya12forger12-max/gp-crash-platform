import type { Redis } from "ioredis";

export interface RateLimitDecision {
  /** True when the request may proceed. */
  allowed: boolean;
  /** When !allowed — how long (ms) the client must wait (Retry-After). */
  retryAfterMs: number;
}

export const RATELIMIT_PREFIX = "ratelimit:";

/**
 * Fixed-window per-user/IP rate limiting.
 * Key: `ratelimit:{userId}` for authed, `ratelimit:{ip}` for anonymous.
 * Window: TTL on the key (set on first hit) — cooldown resets with the window.
 * Atomic INCR + EXPIRE via Redis; count=1 first sets the window TTL.
 *
 * Fail-closed: if Redis is unreachable, return `allowed: false` so the
 * service denies the request (429) instead of waving it through. A service
 * that fails open silently disables rate limiting on every Redis outage.
 *
 * @param label optional caller label for observability/metrics
 */
export async function checkRateLimit(
  redis: Redis,
  keyUser: string | null,
  ip: string,
  maxRequests: number,
  windowMs: number,
  label?: string,
): Promise<RateLimitDecision> {
  const id = keyUser ?? ip;
  // The label namespaces the counter per service. Without it every service
  // shares one budget for the same client, so a player using three services
  // burns three times the intended allowance and one noisy service starves
  // the others. An unlabelled call keeps the original key shape.
  const key = label ? `${RATELIMIT_PREFIX}${label}:${id}` : `${RATELIMIT_PREFIX}${id}`;

  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.pexpire(key, windowMs);
    }

    if (count > maxRequests) {
      const ttl = await redis.pttl(key);
      return { allowed: false, retryAfterMs: ttl > 0 ? ttl : windowMs };
    }
    return { allowed: true, retryAfterMs: 0 };
  } catch {
    return { allowed: false, retryAfterMs: windowMs };
  }
}
