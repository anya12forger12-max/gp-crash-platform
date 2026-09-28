import { loadEnv } from "@gp/config";
import { Pool } from "pg";
import { responsibleGamingEnvSchema } from "./env.js";
import { buildResponsibleGamingService } from "./app.js";
import { PgResponsibleGamingRepository, DecisionCache } from "./repo.js";
import { Redis } from "ioredis";

const env = loadEnv(responsibleGamingEnvSchema);
const pool = new Pool({ connectionString: env.DATABASE_URL });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const { app } = await buildResponsibleGamingService({
  env,
  repo: new PgResponsibleGamingRepository(pool),
  cache: new DecisionCache(redis, env.DECISION_TTL_SECONDS),
});

const shutdown = async () => {
  await app.close().catch(() => undefined);
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  app.log.info({ port: env.PORT }, "responsible gaming service listening");
} catch (err) {
  app.log.error({ err }, "failed to start");
  await shutdown();
  process.exit(1);
}
