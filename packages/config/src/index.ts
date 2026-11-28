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
 * Opt-in provider→operator bridge (17_OPERATOR_INTEGRATION.md). Disabled by
 * default: a partial configuration is a startup error, not a half-enabled
 * settlement rail. No money or session state changes until every external
 * input from TODO_HUMAN.md §G is present.
 */
export const operatorEnvFields = z.object({
  OPERATOR_INTEGRATION_ENABLED: z.enum(["true", "false"]).default("false"),
  OPERATOR_ID: z.string().min(1).optional(),
  OPERATOR_CALLBACK_BASE_URL: z.string().url().optional(),
  OPERATOR_LAUNCH_SECRET: z.string().min(16).optional(),
  OPERATOR_CALLBACK_SECRET: z.string().min(16).optional(),
  OPERATOR_LAUNCH_RETURN_URL: z.string().url().optional(),
  /** Operator-hosted page that receives the signed launch assertion. */
  OPERATOR_LAUNCH_URL: z.string().url().optional(),
  /** Existing admin id used for hash-chained dispatcher failure audit rows. */
  OPERATOR_AUDIT_ADMIN_ID: z.string().uuid().optional(),
  OPERATOR_LAUNCH_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  OPERATOR_CALLBACK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  OPERATOR_CALLBACK_BACKOFF_MS: z.coerce.number().int().positive().default(1000),
});

/**
 * Shared fail-closed guard. Services that own their own env schema can spread
 * `operatorEnvFields.shape` and reuse this refinement instead of importing the
 * full base env (which would demand unrelated JWT secrets).
 */
export function operatorEnvGuards(
  env: z.infer<typeof operatorEnvFields> & { NODE_ENV?: string },
  ctx: z.RefinementCtx,
): void {
  if (env.OPERATOR_INTEGRATION_ENABLED !== "true") return;
  const required = [
    "OPERATOR_ID",
    "OPERATOR_CALLBACK_BASE_URL",
    "OPERATOR_LAUNCH_SECRET",
    "OPERATOR_CALLBACK_SECRET",
    "OPERATOR_LAUNCH_RETURN_URL",
    "OPERATOR_LAUNCH_URL",
    "OPERATOR_AUDIT_ADMIN_ID",
  ] as const;
  for (const key of required) {
    if (!env[key]) {
      ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when the operator bridge is enabled` });
    }
  }
  if (env.NODE_ENV === "production" && !env.OPERATOR_CALLBACK_BASE_URL?.startsWith("https://")) {
    ctx.addIssue({ code: "custom", path: ["OPERATOR_CALLBACK_BASE_URL"], message: "production callbacks require HTTPS" });
  }
  if (env.NODE_ENV === "production" && !env.OPERATOR_LAUNCH_URL?.startsWith("https://")) {
    ctx.addIssue({ code: "custom", path: ["OPERATOR_LAUNCH_URL"], message: "production launch requires HTTPS" });
  }
}

export const operatorEnvSchema = baseEnvSchema
  .extend(operatorEnvFields.shape)
  .superRefine(operatorEnvGuards);

export type OperatorEnv = z.infer<typeof operatorEnvSchema>;

export function operatorBridgeEnabled(env: Pick<OperatorEnv, "OPERATOR_INTEGRATION_ENABLED">): boolean {
  return env.OPERATOR_INTEGRATION_ENABLED === "true";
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
  return parsed.data;
}
export * from "./http.js";
export * from "./client-ip.js";

export { assertDependenciesReachable } from "./dependencies.js";
export * from "./responsible-gaming.js";
export { fetchWithTimeout, CircuitBreaker, type FetchOptions } from "./http-client.js";
export { checkRateLimit, type RateLimitDecision, RATELIMIT_PREFIX } from "./ratelimit.js";
