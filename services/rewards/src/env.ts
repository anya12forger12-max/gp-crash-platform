import { z } from "zod";

/**
 * Rewards env.
 *
 * Two switches matter more than the rest, and both default to the conservative
 * side:
 *
 *   MONETARY_REWARDS_ENABLED defaults FALSE. The prompt's reward vocabulary
 *   ("milestones", "incentivise") is satisfied by achievements and streaks, which
 *   cost nothing and cannot be laundered into cash. Monetary credit has to be
 *   switched on deliberately, because it creates a liability and a withdrawal
 *   route that did not previously exist.
 *
 *   MAX_MONETARY_REWARD is a hard ceiling, not a default. A per-reward amount
 *   above it is refused, so a misconfigured catalogue cannot mint arbitrary value.
 */
/**
 * Environment variables arrive as strings. `z.coerce.boolean()` is unsafe for
 * them because Boolean("false") is true; parse the common truthy/falsy
 * spellings explicitly and reject anything else.
 */
const envBoolean = (defaultValue: boolean) =>
  z
    .preprocess((value) => {
      if (typeof value === "boolean") return value;
      if (typeof value === "string") {
        const normalized = value.trim().toLowerCase();
        if (["true", "1", "yes", "on"].includes(normalized)) return true;
        if (["false", "0", "no", "off", ""].includes(normalized)) return false;
      }
      return value;
    }, z.boolean())
    .default(defaultValue);

export const rewardsEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3013),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  WALLET_URL: z.string().url().optional(),
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  MONETARY_REWARDS_ENABLED: envBoolean(false),
  /** hard ceiling on any single monetary reward, whatever the catalogue says */
  MAX_MONETARY_REWARD: z.string().default("50"),
  /** a reward may never push a player past this share of their own loss limit */
  MAX_REWARD_VS_LOSS_LIMIT: z.coerce.number().min(0).max(1).default(0.1),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type RewardsEnv = z.output<typeof rewardsEnvSchema>;
