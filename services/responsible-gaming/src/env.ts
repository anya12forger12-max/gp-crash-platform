import { z } from "zod";

/**
 * Responsible gaming env.
 *
 * Every value here is a control. Defaults are deliberately CONSERVATIVE rather
 * than permissive: a default that allows unlimited deposits is not a safe
 * starting position for a real-money platform, so the limits below are ceilings
 * that must be lowered per-jurisdiction, not floors that can be left alone.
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

export const responsibleGamingEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3012),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  /**
   * Auth is called on its internal logout-all route when an exclusion is
   * created. The decision cache alone cannot close sockets that are already
   * open, so this hop is part of the RG control, not a best-effort notification.
   */
  AUTH_URL: z.string().url().default("http://localhost:3001"),
  /** refuse all play for accounts that have not completed age attestation */
  REQUIRE_AGE_ATTESTATION: envBoolean(true),
  /** minimum age accepted from a date-of-birth declaration (never stored) */
  MIN_AGE: z.coerce.number().int().min(16).max(21).default(18),
  /**
   * Hard ceiling on a single deposit, regardless of what the account's own limit
   * says. A per-account limit can be raised; this cannot be raised by a player.
   */
  MAX_DEPOSIT_AMOUNT: z.string().default("10000"),
  /** rolling window the deposit limit is measured over, in hours */
  DEPOSIT_LIMIT_WINDOW_HOURS: z.coerce.number().int().positive().max(720).default(168),
  /** default per-account deposit limit, used when an account sets none */
  DEFAULT_DEPOSIT_LIMIT: z.string().default("1000"),
  DEFAULT_WEEKLY_LOSS_LIMIT: z.string().default("2000"),
  /** a session with no activity for this long is ended */
  DEFAULT_SESSION_LIMIT_MINUTES: z.coerce.number().int().positive().max(1440).default(120),
  /** how long a gateway enforcement decision is cached; keep short */
  DECISION_TTL_SECONDS: z.coerce.number().int().positive().max(300).default(15),
  /** allow an operator to lift a limit; players can only ever lower one */
  ALLOW_OPERATOR_LIMIT_RAISE: envBoolean(false),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type ResponsibleGamingEnv = z.output<typeof responsibleGamingEnvSchema>;
