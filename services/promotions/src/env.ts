import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

export const promotionsEnvSchema = baseEnvSchema.extend({
  REDIS_URL: z.string().default("redis://localhost:6379"),
  CORS_ORIGIN: z.string().default("https://localhost,http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  RESPONSIBLE_GAMING_URL: z.string().optional(),
  WALLET_URL: z.string().optional(),
});

export type PromotionsEnv = z.infer<typeof promotionsEnvSchema>;
export const loadEnv = promotionsEnvSchema.parse;
