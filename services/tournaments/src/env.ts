import { z } from "zod";

/**
 * Tournament env.
 *
 * The defaults here are caps, not floors, and the caps are the responsible-gaming
 * position rather than an operator preference:
 *
 *   ENTRY_FEE_CAP and MAX_ENTRIES bound how much of a player's bankroll and
 *   attention a single event can absorb. A tournament is socially competitive and
 *   time-boxed, which are the two properties most associated with chasing
 *   behaviour, so the ceiling is a protection rather than a business setting.
 *
 *   PRIZE_TO_STAKE_MINIMUM bounds the house contribution. A tournament that pays
 *   less than it takes is a fee with a leaderboard attached; requiring a
 *   documented minimum ratio makes the event self-describing.
 */
export const tournamentsEnvSchema = z.object({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3014),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  WALLET_URL: z.string().url().optional(),
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  /** hard ceiling on what a player may pay to enter one tournament */
  ENTRY_FEE_CAP: z.string().default("100"),
  /** hard ceiling on participants, so a single event cannot run unbounded */
  MAX_ENTRIES: z.coerce.number().int().positive().max(100_000).default(10_000),
  /** the house must put up at least this share of the prize pool */
  PRIZE_TO_STAKE_MINIMUM: z.coerce.number().min(0).max(10).default(0.5),
  /** how often a finished tournament may be settled before it is considered stuck */
  SETTLE_ATTEMPTS: z.coerce.number().int().positive().max(10).default(3),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type TournamentsEnv = z.output<typeof tournamentsEnvSchema>;
