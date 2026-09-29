import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/**
 * Gateway env = baseEnvSchema (JWT secrets, SERVICE_TOKEN, CORS_ORIGIN,
 * DATABASE_URL, REDIS_URL, LOG_LEVEL, NODE_ENV, base service URLs) plus the
 * four upstream URLs the gateway routes to that the base schema doesn't carry
 * (REALTIME_URL, VIP_URL, REFERRAL_URL, OTA_URL) and the rate-limit knobs.
 */
export const gatewayEnvSchema = baseEnvSchema.extend({
  REALTIME_URL: z.string().url().optional(),
  /**
   * Responsible gaming service. REQUIRED in production.
   *
   * The gateway is the enforcement point for exclusions, age attestation and
   * limits precisely because a check a new service can forget is not a control.
   * Optional only so the gateway can boot for local work; the hook below refuses
   * to serve a player request when it is unset in production.
   */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  VIP_URL: z.string().url().optional(),
  REFERRAL_URL: z.string().url().optional(),
  OTA_URL: z.string().url().optional(),
  REWARDS_URL: z.string().url().optional(),
  TOURNAMENTS_URL: z.string().url().optional(),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md §B.1: admin endpoints are
  // rate limited per client IP, on a budget separate from player traffic.
  ADMIN_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  ADMIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // §B.1: public credential endpoints get a much tighter per-IP budget than
  // authenticated traffic, so password/TOTP guessing is not rate-free.
  PUBLIC_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(10),
  PUBLIC_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
});

export type GatewayEnv = z.output<typeof gatewayEnvSchema>;