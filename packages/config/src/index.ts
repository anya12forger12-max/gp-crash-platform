import { z } from "zod";

/**
 * Node envs supported across the platform.
 */
export const NodeEnvSchema = z.enum(["development", "test", "production", "staging"]);

/**
 * Per-service environment loader backed by zod.
 * Add per-service fields by extending/merging schemas with `...baseSchema.shape`.
 */
export const baseEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema.default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  SERVICE_TOKEN: z.string().min(8),
  /**
   * Dedicated credential for the wallet's internal money endpoints. Callers
   * fall back to SERVICE_TOKEN when unset, so a deployment can isolate the
   * most sensitive surface without breaking every local `.env`.
   */
  WALLET_SERVICE_TOKEN: z.string().min(16).optional(),
  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  ADMIN_JWT_SECRET: z.string().optional(),
  /**
   * Local dev origins: the Vite SPA on 5173 and the two Capacitor WebView
   * origins. A release APK is served from `https://localhost`, while a
   * `CAP_DEV=1` build talks to the local stack over plain http -- without its
   * own origin in this list every request from that build dies as a CORS error
   * ("Failed to fetch") even though it reached the gateway. Production supplies
   * an explicit allowlist, so widening the *default* costs nothing there.
   */
  CORS_ORIGIN: z.string().default("https://localhost,http://localhost,http://localhost:5173"),
  AUTH_URL: z.string().optional(),
  WALLET_URL: z.string().optional(),
  GAME_URL: z.string().optional(),
  HISTORY_URL: z.string().optional(),
  PAYMENT_URL: z.string().optional(),
  ADMIN_RISK_URL: z.string().optional(),
  CDN_BASE_URL: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

/** Credential to present to the wallet's internal API. */
export function walletServiceToken(env: { WALLET_SERVICE_TOKEN?: string; SERVICE_TOKEN: string }): string {
  return env.WALLET_SERVICE_TOKEN ?? env.SERVICE_TOKEN;
}

/**
 * Strip the IPv4-mapped prefix Node reports for loopback peers so a configured
 * `127.0.0.1` matches the socket's `::ffff:127.0.0.1` (and vice versa).
 */
export function normalizeIp(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/** Parse a comma-separated allowlist of proxy peers into a comparable set. */
export function parseTrustedProxies(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map(normalizeIp).filter((ip) => ip.length > 0));
}

/**
 * Resolve the client address from a request, consulting forwarding headers ONLY
 * when the immediate peer is an explicitly trusted proxy.
 *
 * The rightmost X-Forwarded-For hop is chosen because that is the value an
 * edge proxy appends; the leftmost is client-controlled. X-Real-IP is preferred
 * because a correctly configured edge overwrites it with $remote_addr.
 */
export function clientIpFromRequest(
  req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } },
  trusted: ReadonlySet<string>,
): string {
  const peer = normalizeIp(req.socket?.remoteAddress ?? "unknown");
  if (!trusted.has(peer)) return peer;
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim().length > 0) return real.trim();
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",").map((v) => v.trim()).filter(Boolean).at(-1) ?? peer;
  }
  return peer;
}

/**
 * Secrets that must never share a value in a deployed environment.
 *
 * Reusing one value collapses the trust boundaries between components: a minted
 * access token becomes a valid refresh token, anyone holding the internal
 * service token can sign admin tokens, and a leaked signing key grants every
 * capability at once. Development defaults are deliberately identical so the
 * stack boots from `.env.example`; production must supply distinct values.
 */
const DISTINCT_SECRET_KEYS = [
  "SERVICE_TOKEN",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "ADMIN_JWT_SECRET",
] as const;

function assertDistinctSecrets(env: Record<string, unknown>): string[] {
  if (env.NODE_ENV !== "production" && env.NODE_ENV !== "staging") return [];
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const key of DISTINCT_SECRET_KEYS) {
    const value = env[key];
    if (typeof value !== "string" || value.length === 0) continue;
    const owner = seen.get(value);
    if (owner) problems.push(`${key} must differ from ${owner}`);
    else seen.set(value, key);
  }
  return problems;
}

/**
 * Loads and validates an environment object. Throws with a list of problems if invalid.
 */
export function loadEnv<T extends z.ZodTypeAny>(schema: T, source: Record<string, unknown> = process.env): T["_output"] {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const secretIssues = assertDistinctSecrets(parsed.data as Record<string, unknown>);
  if (secretIssues.length > 0) throw new Error(`Invalid environment: ${secretIssues.join("; ")}`);
  return parsed.data;
}
export * from "./http.js";

export { assertDependenciesReachable } from "./dependencies.js";
export * from "./responsible-gaming.js";
export { fetchWithTimeout, CircuitBreaker, type FetchOptions } from "./http-client.js";
export { checkRateLimit, type RateLimitDecision, RATELIMIT_PREFIX } from "./ratelimit.js";
