import { z } from "zod";

/**
 * Support service env: base (DB, Redis, SERVICE_TOKEN) only.
 *
 * This service never moves money and has no wallet/game clients. It stores
 * tickets and messages, and records every agent view/action in its own
 * event table. The hash-chained admin audit trail stays in admin-risk,
 * which proxies agent calls here and writes the audit entry.
 */
export const supportEnvSchema = z.object({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3015),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type SupportEnv = z.output<typeof supportEnvSchema>;
