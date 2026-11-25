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
  /** HMAC key for password-reset OTP hashes; production must set this. */
  OTP_HMAC_SECRET: z.string().min(16).optional(),
  /**
   * Optional dedicated key for signed email-verification links. Falls back to
   * OTP_HMAC_SECRET so a deployment that already configured reset OTPs does
   * not need a second secret to enable onboarding verification.
   */
  EMAIL_VERIFICATION_SECRET: z.string().min(16).optional(),
  /** Public SPA origin used to build the verification link in the email. */
  EMAIL_VERIFICATION_BASE_URL: z.string().url().optional(),
}).refine((env) => env.NODE_ENV !== "production" || Boolean(env.OTP_HMAC_SECRET), {
  path: ["OTP_HMAC_SECRET"],
  message: "OTP_HMAC_SECRET is required in production",
});

export type AuthEnv = z.output<typeof authEnvSchema>;