import { z } from "zod";

/** VIP Club env. Rakeback is credited to the wallet on claim, never automatically. */
export const vipEnvSchema = z.object({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3007),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  WALLET_URL: z.string().url().optional(),
  // Platform house-edge rate from platform_config.house_edge. VIP owns a
  // separate schema, so the deployed value is injected at startup; the seeded
  // platform default is 0.01.
  HOUSE_EDGE: z.coerce.number().min(0).max(1).default(0.01),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type VipEnv = z.output<typeof vipEnvSchema>;
