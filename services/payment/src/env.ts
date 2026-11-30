import { z } from "zod";
import { canonicalNetwork } from "./payment.js";

/**
 * Payment service env.
 *
 * Deposit crediting is deliberately *not* automatic: a deposit only credits the
 * wallet once a provider webhook has been signature-verified AND the required
 * number of confirmations has been reached (financial prompt §A).
 */
export const paymentEnvSchema = z.object({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3006),
  DATABASE_URL: z.string().min(1).url(),
  REDIS_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  /** Block confirmations per network (financial prompt §A). */
  CRYPTO_CONFIRMATIONS: z.string().default("BTC:3,ETH:12,TRX:20,SOL:31"),
  /** Withdrawals at or above this go to `awaiting_approval` for the risk engine. */
  WITHDRAW_REVIEW_THRESHOLD: z.string().default("1000"),
  /** HMAC secret shared with the crypto provider's webhook sender. */
  CRYPTO_WEBHOOK_SECRET: z.string().min(16).optional(),
  FIAT_WEBHOOK_SECRET: z.string().min(16).optional(),
  WALLET_URL: z.string().url().optional(),
  /** Provider payout adapter. Without it withdrawals fail closed instead of being marked approved and never paid. */
  PAYOUT_API_URL: z.string().url().optional(),
  /** Token for the payout adapter; falls back to SERVICE_TOKEN when omitted. */
  PAYOUT_API_TOKEN: z.string().min(16).optional(),
  /** RG must be re-checked when the provider credits a deposit, not only at initiation. */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  /** Deployment/provider names from 09_DEPLOYMENT.md; reserved for provider adapters. */
  CRYPTO_PROVIDER_API_KEY: z.string().optional(),
  FIAT_PROVIDER_API_KEY: z.string().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
}).superRefine((env, ctx) => {
  // A deposit may only credit after the RG service has re-checked at the point
  // money moves. Production/staging must therefore name that service at boot;
  // local demos and tests can inject a checker instead.
  if ((env.NODE_ENV === "production" || env.NODE_ENV === "staging") && !env.RESPONSIBLE_GAMING_URL) {
    ctx.addIssue({
      code: "custom",
      path: ["RESPONSIBLE_GAMING_URL"],
      message: "RESPONSIBLE_GAMING_URL is required outside development/test",
    });
  }
});

export type PaymentEnv = z.output<typeof paymentEnvSchema>;

/**
 * Required confirmations per network, defaults per
 * OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md section A. Keys are canonicalised
 * (TRX -> TRC20) so a config value and a network name always meet on the same key.
 */
export function confirmationRequirements(raw: string): Record<string, number> {
  const out: Record<string, number> = { BTC: 3, ETH: 12, TRC20: 20, SOL: 31 };
  for (const part of raw.split(",")) {
    const [coin, depth] = part.split(":").map((s) => s.trim());
    if (!coin || !depth || !/^\d+$/.test(depth)) continue;
    out[canonicalNetwork(coin)] = Number(depth);
  }
  return out;
}
