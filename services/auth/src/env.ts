import { z } from "zod";
import { baseEnvSchema, DEFAULT_TRUSTED_PROXIES } from "@gp/config";

/** Auth service env: base (JWT secrets, SERVICE_TOKEN, DATABASE_URL, REDIS_URL) + token TTLs. */
export const authEnvSchema = baseEnvSchema.extend({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  SERVICE_TOKEN: z.string().min(16),
  ACCESS_TOKEN_TTL_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  REFRESH_TOKEN_TTL_MS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60 * 1000),
  REDIS_SESSION_TTL_MS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60 * 1000),
  TRUSTED_PROXY_IPS: z.string().default(DEFAULT_TRUSTED_PROXIES),
  /** HMAC key for password-reset OTP digests. Missing/short keys fail startup. */
  OTP_HMAC_SECRET: z.string().min(16),
  /**
   * Password-reset OTP hand-off. `console` prints the code for local use only;
   * `webhook` POSTs it to the notification provider. Production requires the
   * webhook so a reset code is never written to application logs.
   */
  OTP_DELIVERY_MODE: z.enum(["console", "webhook"]).default("console"),
  OTP_DELIVERY_URL: z.string().url().optional(),
  /**
   * Responsible-gaming service. Account closure asks it to erase the player's
   * attestation, exclusions and limits; unset skips that peer.
   */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  /** Peers holding personal data that account closure must erase. */
  CHAT_URL: z.string().url().optional(),
  PERSONALIZATION_URL: z.string().url().optional(),
  LEADERBOARD_URL: z.string().url().optional(),
  REFERRAL_URL: z.string().url().optional(),
  /** Optional bearer token for the delivery hand-off; empty means unauthenticated. */
  OTP_DELIVERY_TOKEN: z.string().optional(),
})
  .refine(
    (env) => env.NODE_ENV !== "production" || (env.OTP_DELIVERY_MODE === "webhook" && Boolean(env.OTP_DELIVERY_URL)),
    {
      path: ["OTP_DELIVERY_URL"],
      message: "production requires OTP_DELIVERY_MODE=webhook and OTP_DELIVERY_URL",
    },
  );

export type AuthEnv = z.output<typeof authEnvSchema>;