import { z } from "zod";

/**
 * Personalization service configuration.
 *
 * Retention is a control, not a tuning knob: activity events are kept only as
 * long as they are needed for aggregate product analytics, and an operator
 * cannot configure a longer window than EVENT_MAX_RETENTION_DAYS.
 */
export const personalizationEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3023),
  DATABASE_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** default retention for minimal activity events */
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  /** hard ceiling; a larger configured value is rejected at boot */
  EVENT_MAX_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(180),
  /** maximum events accepted from one player in a rolling hour */
  MAX_EVENTS_PER_USER_HOUR: z.coerce.number().int().min(1).max(1000).default(120),
}).superRefine((value, ctx) => {
  if (value.EVENT_RETENTION_DAYS > value.EVENT_MAX_RETENTION_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["EVENT_RETENTION_DAYS"],
      message: "EVENT_RETENTION_DAYS cannot exceed EVENT_MAX_RETENTION_DAYS",
    });
  }
});

export type PersonalizationEnv = z.output<typeof personalizationEnvSchema>;
