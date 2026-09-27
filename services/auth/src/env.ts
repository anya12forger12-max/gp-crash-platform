import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/** Auth service env: base (JWT secrets, SERVICE_TOKEN, DATABASE_URL, REDIS_URL) + token TTLs. */
export const authEnvSchema = baseEnvSchema.extend({
  SERVICE_TOKEN: z.string().min(16),
  ACCESS_TOKEN_TTL_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  REFRESH_TOKEN_TTL_MS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60 * 1000),
  REDIS_SESSION_TTL_MS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60 * 1000),
});

export type AuthEnv = z.output<typeof authEnvSchema>;