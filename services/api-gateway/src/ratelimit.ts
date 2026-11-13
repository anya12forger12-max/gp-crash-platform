/**
 * The rate limiter lives in @gp/config so every service that enforces a request
 * budget shares one implementation (and one key namespace per service).
 * This module stays as a thin re-export so existing gateway imports keep working.
 */
export { checkRateLimit, RATELIMIT_PREFIX, type RateLimitDecision } from "@gp/config";
