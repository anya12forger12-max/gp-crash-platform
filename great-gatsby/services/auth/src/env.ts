import { z } from "zod";

export const AuthEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL_MS: z.coerce.number().default(900_000), // 15 minutes
  JWT_REFRESH_TTL_MS: z.coerce.number().default(604_800_000), // 7 days
  BCRYPT_ROUNDS: z.coerce.number().default(12),
  LOG_LEVEL: z.string().default("info"),
});

export type AuthEnv = z.infer<typeof AuthEnvSchema>;

export function loadAuthEnv(): AuthEnv {
  return AuthEnvSchema.parse({
    PORT: process.env.PORT,
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
    JWT_ACCESS_TTL_MS: process.env.JWT_ACCESS_TTL_MS,
    JWT_REFRESH_TTL_MS: process.env.JWT_REFRESH_TTL_MS,
    BCRYPT_ROUNDS: process.env.BCRYPT_ROUNDS,
  });
}
