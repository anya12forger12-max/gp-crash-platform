import { z } from "zod";

export const LeaderboardEnvSchema = z.object({
  // the Postgres connection. The fork passed the pool `REDIS_URL`, which in this platform is a Redis address -- so the pool was pointed at the wrong server and `pg` cannot speak that protocol.
  DATABASE_URL: z.string().url(),
  // the browser origins allowed to call this service. The handlers read `env.CORS_ORIGIN`, but the schema never declared it, so the property did not exist on the parsed type and the service did not compile.
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PORT: z.coerce.number().int().positive().default(3020),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  // Only game services holding this token may record authoritative results.
  SERVICE_TOKEN: z.string().min(32, "SERVICE_TOKEN must be at least 32 characters"),
  LOG_LEVEL: z.string().default("info"),
});

export type LeaderboardEnv = z.infer<typeof LeaderboardEnvSchema>;

export function loadLeaderboardEnv(): LeaderboardEnv {
  return LeaderboardEnvSchema.parse({
    DATABASE_URL: process.env.DATABASE_URL,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    PORT: process.env.PORT,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    SERVICE_TOKEN: process.env.SERVICE_TOKEN,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
