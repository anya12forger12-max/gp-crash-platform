import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { historyEnvSchema } from "./env.js";
import { PgHistoryRepository } from "./repo.js";
import { buildHistoryService } from "./app.js";
import { isBetStatus } from "./history.js";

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
    const p = envelope.payload as {
      betId?: string;
      userId?: string;
      username?: string;
      roundId?: string;
      game?: string;
      amount?: string;
      multiplier?: string;
      payout?: string;
      status?: string;
    };
    if (!p.betId || !p.userId || !p.roundId || !isBetStatus(p.status)) return;
    await repo.record({
      betId: p.betId,
      userId: p.userId,
      username: p.username ?? null,
      roundId: p.roundId,
      game: p.game ?? "crash",
      amount: p.amount ?? "0",
      multiplier: p.multiplier ?? null,
      payout: p.payout ?? "0",
      status: p.status,
      // The event carries no settlement timestamp of its own; the bus envelope
      // does. Without this every leaderboard/top-wins window filters out live
      // rows because their settled_at is NULL.
      settledAt: envelope.publishedAt,
    });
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
  await app.listen({ port: PORT, host: process.env.HOST ?? "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "history service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { HistoryEnv } from "./env.js";
export { historyEnvSchema } from "./env.js";
export { buildHistoryService, type HistoryAppDeps } from "./app.js";
