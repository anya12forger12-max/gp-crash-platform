import { z } from "zod";

export const GatewayEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  AUTH_URL: z.string().url().default("http://localhost:3001"),
  CHAT_URL: z.string().url().default("http://localhost:3002"),
  GAME_ENGINE_URL: z.string().url().default("http://localhost:3003"),
  PICTIONARY_URL: z.string().url().default("http://localhost:3004"),
  CODENAMES_URL: z.string().url().default("http://localhost:3005"),
  GIN_RUMMY_URL: z.string().url().default("http://localhost:3006"),
  LEADERBOARD_URL: z.string().url().default("http://localhost:3007"),
  REALTIME_URL: z.string().url().default("http://localhost:3008"),
  LOG_LEVEL: z.string().default("info"),
});

export type GatewayEnv = z.infer<typeof GatewayEnvSchema>;

export function loadGatewayEnv(): GatewayEnv {
  return GatewayEnvSchema.parse({
    PORT: process.env.PORT,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    AUTH_URL: process.env.AUTH_URL,
    CHAT_URL: process.env.CHAT_URL,
    GAME_ENGINE_URL: process.env.GAME_ENGINE_URL,
    PICTIONARY_URL: process.env.PICTIONARY_URL,
    CODENAMES_URL: process.env.CODENAMES_URL,
    GIN_RUMMY_URL: process.env.GIN_RUMMY_URL,
    LEADERBOARD_URL: process.env.LEADERBOARD_URL,
    REALTIME_URL: process.env.REALTIME_URL,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
