import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { otaEnvSchema } from "./env.js";
import { PgOtaRepository } from "./repo.js";
import { buildOtaService } from "./app.js";

const env = loadEnv(otaEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const app = await buildOtaService({ env, repo: new PgOtaRepository(pool) });

const stop = async (): Promise<void> => {
  await app.close();
  await pool.end();
  redis.disconnect();
};

process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

try {
  await app.listen({ port: env.PORT, host: process.env.HOST ?? "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "ota service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { OtaEnv } from "./env.js";
export { otaEnvSchema } from "./env.js";
export { buildOtaService, type OtaAppDeps } from "./app.js";
