import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv, assertDependenciesReachable, checkResponsibleGaming } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { walletEnvSchema } from "./env.js";
import { PgWalletRepository } from "./repo.js";
import { buildWalletService, type WalletService } from "./app.js";
import { DoubleEntryLedger } from "./ledger.js";

const env = loadEnv(walletEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);

// The double-entry ledger is not optional at runtime. The bonus routes refuse
// with 503 when it is absent -- deliberately, because paying a promotional bonus
// into the main balance would make it withdrawable and turn every reward into a
// route around the deposit limit -- which means an entrypoint that forgot to pass
// it would ship a rewards programme that pays nothing. Constructing it here,
// unconditionally, is what makes that impossible.
const ledger = new DoubleEntryLedger(pool);

// A wallet with no Redis or no database has nothing correct to serve, and the
// alternative is an opaque `MaxRetriesPerRequestError` from inside ioredis with no
// indication that Redis is the cause.
//
// This has to run before the first dependency *use*, not merely before listening:
// `await bus.subscribe(...)` below is itself a Redis round trip, so a check placed
// in start() is never reached -- the process has already died by then. That ordering
// is the whole point, and it is not obvious enough to leave to a reader.
await assertDependenciesReachable({ redis, pool });

const app: WalletService = await buildWalletService({
  env,
  repo: new PgWalletRepository(pool),
  redis,
  ledger,
  publish: (type, payload) => bus.publish(type, payload),
  // The wallet is the last place every real movement passes through, including
  // payment webhooks and internal bet debits that never see the gateway. Use
  // the same shared control as the gateway, with explicit intent rather than a
  // synthetic HTTP path.
  checkRg: async ({ userId, action, amount, sessionId }) =>
    checkResponsibleGaming({
      redis,
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId,
      action,
      amount,
      sessionId,
      method: "POST",
      path: "/v1/wallet/internal",
    }),
});

// Consume user.registered so a brand-new account always has a wallet before the
// first balance read or wager debit (04_REALTIME_EVENTS.md).
// Return the handler promise. EventBus awaits it to retry and dead-letter a
// failure; a `void` here turns a rejected write into an unhandled rejection,
// which terminates the service on modern Node instead of reaching the DLQ.
const stopConsuming = await bus.subscribe(
  (envelope) => app.handleUserRegistered(envelope.payload),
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
    await app.listen({ port: PORT, host: process.env.HOST ?? "0.0.0.0" });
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