import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/** Wallet service env: base (DB, Redis, SERVICE_TOKEN) — no JWT secrets needed (no own tokens). */
export const walletEnvSchema = baseEnvSchema.extend({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  DATABASE_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  /**
   * HMAC secret for the signed operator wallet sandbox (`/v1/operator/wallet/*`).
   * Optional at boot so deployments without that surface still start; the routes
   * themselves refuse every request with 503 when it is absent.
   */
  OPERATOR_WEBHOOK_SECRET: z.string().min(16).optional(),
  JWT_ACCESS_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
});

export type WalletEnv = z.output<typeof walletEnvSchema>;