import { z } from "zod";

export const GameEngineEnvSchema = z.object({
  // the Postgres connection. The fork passed the pool `REDIS_URL`, which in this platform is a Redis address -- so the pool was pointed at the wrong server and `pg` cannot speak that protocol.
  DATABASE_URL: z.string().url(),
  // the browser origins allowed to call this service. The handlers read `env.CORS_ORIGIN`, but the schema never declared it, so the property did not exist on the parsed type and the service did not compile.
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PORT: z.coerce.number().int().positive().default(3018),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  REALTIME_URL: z.string().url().default("http://localhost:3010"),
  LOG_LEVEL: z.string().default("info"),
});

export type GameEngineEnv = z.infer<typeof GameEngineEnvSchema>;

export function loadGameEngineEnv(): GameEngineEnv {
  return GameEngineEnvSchema.parse({
    DATABASE_URL: process.env.DATABASE_URL,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    PORT: process.env.PORT,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
    REALTIME_URL: process.env.REALTIME_URL,
    LOG_LEVEL: process.env.LOG_LEVEL,
  });
}
