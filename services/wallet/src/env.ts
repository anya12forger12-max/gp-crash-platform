import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/** Wallet service env: base (DB, Redis, SERVICE_TOKEN) — no JWT secrets needed (no own tokens). */
export const walletEnvSchema = baseEnvSchema.extend({
  DATABASE_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  JWT_ACCESS_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
});

export type WalletEnv = z.output<typeof walletEnvSchema>;