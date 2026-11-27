import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { historyEnvSchema } from "./env.js";
import { PgHistoryRepository } from "./repo.js";
import { buildHistoryService } from "./app.js";
import { recordSettlement } from "./ingest.js";

const env = loadEnv(historyEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgHistoryRepository(pool);

const app = await buildHistoryService({ env, repo });

/**
 * The bet ledger read model. Fed by `bet.settled`, keyed on bet_id so a
 * redelivered settlement cannot double-insert.
 */
const stopConsuming = await bus.subscribe(
  async (envelope) => {
    await recordSettlement(repo, envelope);
  },
  ["bet.settled"],
  { group: "history-consumers", consumer: `history-${process.pid}`, maxRetries: 5, blockMs: 5000 },
);

const stop = async (): Promise<void> => {
  await stopConsuming();
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
};

process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "history service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { HistoryEnv } from "./env.js";
export { historyEnvSchema } from "./env.js";
export { buildHistoryService, type HistoryAppDeps } from "./app.js";
