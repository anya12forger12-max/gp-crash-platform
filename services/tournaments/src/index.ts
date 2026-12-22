import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";

import { tournamentsEnvSchema } from "./env.js";
import { PgTournamentsRepository } from "./repo.js";
import { buildTournamentsService } from "./app.js";

/** Entry point. Env is validated before anything binds a port or opens a socket. */
const env = loadEnv(tournamentsEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);

const app = await buildTournamentsService({
  env,
  repo: new PgTournamentsRepository(pool),
  bus,
  publish: (type, payload) => bus.publish(type as never, payload),
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down tournaments service");
  try {
    await app.close();
    await pool.end();
    redis.disconnect();
    await bus.close();
  } finally {
    process.exit(0);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

try {
  await app.listen({ port: PORT, host: process.env.HOST ?? "0.0.0.0" });
  app.log.info({ port: PORT, entryFeeCap: env.ENTRY_FEE_CAP }, "tournaments service listening");
} catch (err) {
  app.log.error({ err }, "tournaments service failed to start");
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
  process.exit(1);
}

export { buildTournamentsService } from "./app.js";
export { tournamentsEnvSchema, type TournamentsEnv } from "./env.js";
export { PgTournamentsRepository, type TournamentsRepository } from "./repo.js";
