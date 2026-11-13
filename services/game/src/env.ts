import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/** Game service env: base (DB, Redis, SERVICE_TOKEN), wallet URL for bet debits/credits. */
export const gameEnvSchema = baseEnvSchema.extend({
  RATELIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATELIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  DATABASE_URL: z.string().min(1).url(),
  SERVICE_TOKEN: z.string().min(16),
  WALLET_URL: z.string().min(1).url(),
  JWT_ACCESS_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
});

export type GameEnv = z.output<typeof gameEnvSchema>;