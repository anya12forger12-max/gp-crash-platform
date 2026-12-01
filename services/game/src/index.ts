import { Redis } from "ioredis";
import pg from "pg";
import { assertDependenciesReachable, loadEnv, walletServiceToken } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { gameEnvSchema } from "./env.js";
import { PgGameRepository } from "./repo.js";
import { CrashRoundEngine, type PublishEvent } from "./engine.js";
import { HttpWalletClient } from "./wallet.js";
import { HttpUsernameLookup, cachedUsernameLookup, withSettlementUsername } from "./user-lookup.js";
import { buildGameService } from "./app.js";
import { createGameMetrics } from "./metrics.js";
import { createCrashAdapter, createSlotEngine, createRouletteEngine, GameRegistry } from "./engines/index.js";
import { loadEngineConfig, reconcileEngineConfigFromAdmin, syncEngineConfig } from "./config-sync.js";

const env = loadEnv(gameEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
// Route settlements through one enrichment boundary before the engine or the
// route handlers see it, so engine-driven cashouts and outbox replays carry the
// same username as the original bet.placed event.
const usernameLookup = cachedUsernameLookup(new HttpUsernameLookup(env.AUTH_URL, env.SERVICE_TOKEN));
const publish: PublishEvent = withSettlementUsername(
  (type, payload) => bus.publish(type, payload),
  usernameLookup,
);

// A game service with no Redis or no database has nothing correct to serve. The
// alternative is the crash this entrypoint used to produce: an unhandled
// `MaxRetriesPerRequestError` from inside ioredis, with no line saying which
// datastore was down. The check has to run before the first dependency *use*,
// not merely before listening -- `await bus.subscribe(...)` below is itself a
// Redis round trip, so a check placed in start() would never be reached.
await assertDependenciesReachable({ redis, pool });

const repo = new PgGameRepository(pool);
const wallet = new HttpWalletClient(env.WALLET_URL, walletServiceToken(env));

// Admin owns platform_config. Reconcile before deriving config so a change
// published while the process was down is not silently replaced by yesterday's
// local mirror.
const mirrored = await reconcileEngineConfigFromAdmin(repo);
if (mirrored > 0) console.log(`[game] mirrored ${mirrored} config keys from admin.platform_config`);
const config = await loadEngineConfig(repo);

const metrics = createGameMetrics();
const engine = new CrashRoundEngine({
  repo,
  redis,
  config,
  wallet,
  publish,
  publishChannel: (channel, payload) => bus.publishChannel(channel, payload),
  metrics,
});

// The registry is what makes a second game reachable. Without it the slot exists
// only as a tested module: no route could resolve a bet on it, and /v1/games
// could not tell a client it was there. register() runs assertEngineShape, so a
// mis-declared engine fails at startup rather than at the first bet.
const registry = new GameRegistry()
  .register(createCrashAdapter())
  .register(createSlotEngine())
  .register(createRouletteEngine());

const app = await buildGameService({ env, repo, redis, engine, wallet, publish, registry, metrics });

// Follow `config.updated` (published by admin services) and reflect game-affecting
// changes the next round by re-deriving engine config. Round lifecycle is owned by
// the running loop; keys that only affect bet sizing are read live by the routes.
const stopConsuming = await bus.subscribe(
  async (envelope) => {
    // awaited (not fire-and-forget) so a failed mirror is retried by the bus and
    // ultimately dead-lettered, instead of being lost with a success log line
    const applied = await syncEngineConfig(repo, engine, envelope.payload as { key?: unknown; value?: unknown });
    if (applied) {
      app.log.info(`game config updated via config.updated (key=${String((envelope.payload as { key?: unknown }).key)})`);
    }
  },
  ["config.updated"],
  {
    group: "game-consumers",
    consumer: `game-${process.pid}`,
    maxRetries: 5,
    blockMs: 5000,
  },
);

const start = async () => {
  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
    await engine.start();
  } catch (e) {
    app.log.fatal(e, "game service failed to start");
    await stopConsuming();
    await app.close();
    await pool.end();
    redis.disconnect();
    await bus.close();
    process.exit(1);
  }
};

void start();

export type { GameBuildOptions } from "./app.js";
export { buildGameService } from "./app.js";
export { gameEnvSchema, type GameEnv } from "./env.js";