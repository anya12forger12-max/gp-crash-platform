import { z } from "zod";

export const PictionaryEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3004),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  REALTIME_URL: z.string().url().default("http://localhost:3008"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.string().default("info"),
});

export type PictionaryEnv = z.infer<typeof PictionaryEnvSchema>;

export function loadPictionaryEnv(): PictionaryEnv {
  return PictionaryEnvSchema.parse({
    PORT: process.env.PORT,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    REALTIME_URL: process.env.REALTIME_URL,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
