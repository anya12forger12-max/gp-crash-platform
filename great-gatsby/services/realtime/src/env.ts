import { z } from "zod";

export const RealtimeEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3008),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL_MS: z.coerce.number().default(900_000),
  LOG_LEVEL: z.string().default("info"),
});

export type RealtimeEnv = z.infer<typeof RealtimeEnvSchema>;

export function loadRealtimeEnv(): RealtimeEnv {
  return RealtimeEnvSchema.parse({
    PORT: process.env.PORT,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    JWT_ACCESS_TTL_MS: process.env.JWT_ACCESS_TTL_MS,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
