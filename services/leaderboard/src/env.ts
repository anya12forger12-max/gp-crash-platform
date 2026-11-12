import { z } from "zod";

export const LeaderboardEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3007),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.string().default("info"),
});

export type LeaderboardEnv = z.infer<typeof LeaderboardEnvSchema>;

export function loadLeaderboardEnv(): LeaderboardEnv {
  return LeaderboardEnvSchema.parse({
    PORT: process.env.PORT,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
