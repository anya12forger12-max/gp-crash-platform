import { loadEnv } from "@gp/config";
// `pg` is CommonJS; named ESM imports fail at runtime under Node (see the
// responsible-gaming service for the same note).
import pg from "pg";
import { personalizationEnvSchema } from "./env.js";
import { buildPersonalizationService } from "./app.js";
import { PgPersonalizationRepository } from "./repo.js";

const env = loadEnv(personalizationEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

const repo = new PgPersonalizationRepository(pool);
const { app } = await buildPersonalizationService({ env, repo });

// Bounded retention sweep. It runs at boot and hourly; the same operation is
// also available to operators through /internal/retention.
const runSweep = () => {
  void repo.purgeExpired(env.EVENT_RETENTION_DAYS)
    .catch((error) => app.log.error({ error }, "retention sweep failed"));
};
runSweep();
const sweep = setInterval(runSweep, 3600_000);
sweep.unref();

const shutdown = async () => {
  if (sweep) clearInterval(sweep);
  await app.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

try {
  await app.listen({ port: env.PORT, host: process.env.HOST ?? "0.0.0.0" });
  app.log.info({ port: env.PORT }, "personalization service listening");
} catch (error) {
  app.log.error({ error }, "failed to start");
  await shutdown();
  process.exit(1);
}
