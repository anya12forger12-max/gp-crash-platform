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

/**
 * Loads and validates an environment object. Throws with a list of problems if invalid.
 */
export function loadEnv<T extends z.ZodTypeAny>(schema: T, source: Record<string, unknown> = process.env): T["_output"] {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  return parsed.data;
}
export * from "./http.js";
export * from "./client-ip.js";

export { assertDependenciesReachable } from "./dependencies.js";
export * from "./responsible-gaming.js";
export { fetchWithTimeout, CircuitBreaker, type FetchOptions } from "./http-client.js";
export { checkRateLimit, type RateLimitDecision, RATELIMIT_PREFIX } from "./ratelimit.js";
