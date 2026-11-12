import { z } from "zod";

/**
 * Referral & Earn service env. The tier ladder and depth are configurable because
 * the commission structure is a business parameter, not a code constant.
 */
export const referralEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3008),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  /** comma-separated percent per tier, e.g. "5.00,2.00,0.50" */
  REFERRAL_TIER_PERCENTS: z.string().default("5.00,2.00,0.50"),
  REFERRAL_MAX_TIERS: z.coerce.number().int().positive().max(10).default(3),
  WALLET_URL: z.string().url().optional(),
  /** auth internal API, used to reject same-device self-referral */
  AUTH_URL: z.string().url().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type ReferralEnv = z.output<typeof referralEnvSchema>;
