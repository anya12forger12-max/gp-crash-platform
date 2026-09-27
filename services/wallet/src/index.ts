import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { walletEnvSchema } from "./env.js";
import { PgWalletRepository } from "./repo.js";
import { buildWalletService, type WalletService } from "./app.js";

const env = loadEnv(walletEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);

const app: WalletService = await buildWalletService({
  env,
  repo: new PgWalletRepository(pool),
  redis,
  publish: (type, payload) => bus.publish(type, payload),
});

// Consume user.registered so a brand-new account always has a wallet before the
// first balance read or wager debit (04_REALTIME_EVENTS.md).
const stopConsuming = await bus.subscribe(
  (envelope) => void app.handleUserRegistered(envelope.payload as { userId: string }),
  ["user.registered"],
  {
    group: "wallet-consumers",
    consumer: `wallet-${process.pid}`,
    maxRetries: 5,
    blockMs: 5000,
  },
);

const start = async () => {
  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
  } catch (e) {
    app.log.fatal(e, "wallet service failed to start");
    await stopConsuming();
    await app.close();
    await pool.end();
    redis.disconnect();
    await bus.close();
    process.exit(1);
  }
};

void start();

export type { WalletBuildOptions } from "./app.js";
export { buildWalletService } from "./app.js";
export { walletEnvSchema, type WalletEnv } from "./env.js";