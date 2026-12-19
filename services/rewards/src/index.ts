import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";

import { rewardsEnvSchema } from "./env.js";
import { PgRewardsRepository } from "./repo.js";
import { buildRewardsService } from "./app.js";

/** Entry point. Env is validated before anything binds a port or opens a socket. */
const env = loadEnv(rewardsEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);

const app = await buildRewardsService({
  env,
  repo: new PgRewardsRepository(pool),
  bus,
  publish: (type, payload) => bus.publish(type as never, payload),
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down rewards service");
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
  app.log.info(
    { port: PORT, monetaryRewards: env.MONETARY_REWARDS_ENABLED, ceiling: env.MAX_MONETARY_REWARD },
    "rewards service listening",
  );
  if (!env.MONETARY_REWARDS_ENABLED) {
    app.log.warn("monetary rewards are disabled; only achievements and streaks can be claimed");
  }
} catch (err) {
  app.log.error({ err }, "rewards service failed to start");
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
  process.exit(1);
}

export { buildRewardsService } from "./app.js";
export { rewardsEnvSchema, type RewardsEnv } from "./env.js";
export { PgRewardsRepository, type RewardsRepository } from "./repo.js";
