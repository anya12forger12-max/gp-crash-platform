import { loadEnv } from "@gp/config";
// `pg` is CommonJS. Node's native ESM loader cannot statically detect its named
// exports, so `import { Pool }` throws at startup -- the default import is used
// for the same reason every other service here uses it.
import pg from "pg";
import { supportEnvSchema } from "./env.js";
import { buildSupportService } from "./app.js";
import { PgSupportRepository } from "./repo.js";

const env = loadEnv(supportEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

const app = await buildSupportService({ env, repo: new PgSupportRepository(pool) });

const shutdown = async () => {
  await app.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  app.log.info({ port: env.PORT }, "support service listening");
} catch (err) {
  app.log.error({ err }, "failed to start");
  await shutdown();
  process.exit(1);
}
