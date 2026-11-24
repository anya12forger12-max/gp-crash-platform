import { loadEnv } from "@gp/config";
// `pg` is CommonJS. Node's native ESM loader cannot statically detect its named
// exports, so `import { Pool }` throws
// `SyntaxError: The requested module 'pg' does not provide an export named 'Pool'`
// at startup -- which is why this container had never run, and why every other
// service here uses the default import. tsx is lenient enough locally to hide it.
import pg from "pg";
import { responsibleGamingEnvSchema } from "./env.js";
import { buildResponsibleGamingService } from "./app.js";
import { PgResponsibleGamingRepository, DecisionCache } from "./repo.js";
import { Redis } from "ioredis";

const env = loadEnv(responsibleGamingEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const { app } = await buildResponsibleGamingService({
  env,
  // The service token keys the erasure tokens; it is stable across deploys, so
  // suppressions written before an erasure can still be matched afterwards.
  repo: new PgResponsibleGamingRepository(pool, env.SERVICE_TOKEN),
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
