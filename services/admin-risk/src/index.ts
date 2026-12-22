import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv, operatorBridgeEnabled } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { randomUUID } from "node:crypto";
import { adminRiskEnvSchema } from "./env.js";
import { PgAdminRiskRepository } from "./repo.js";
import { seedSuperAdmin } from "./seed.js";
import { buildAdminService, AuthInternalClient } from "./app.js";
import { detectMultiAccountCluster } from "./cluster.js";
import { enqueueOperatorCallbackForEvent, startOperatorDispatcher } from "./operator.js";

const env = loadEnv(adminRiskEnvSchema);

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgAdminRiskRepository(pool);

const publish = <T extends string>(type: T, payload: Record<string, unknown>): Promise<unknown> => bus.publish(type as "config.updated", payload);

const authApi = new AuthInternalClient(env.AUTH_URL, env.SERVICE_TOKEN);

const operatorAudit = async ({ entry, status, attempts, error }: {
  entry: { id: string; type: string; amount: string };
  status: number | null;
  attempts: number;
  error: string;
}): Promise<void> => {
  if (!env.OPERATOR_AUDIT_ADMIN_ID) throw new Error("OPERATOR_AUDIT_ADMIN_ID is required for operator audits");
  await repo.audit({
    adminId: env.OPERATOR_AUDIT_ADMIN_ID,
    ipAddress: "127.0.0.1",
    userAgent: "operator-dispatcher",
    action: "OPERATOR_CALLBACK_FAILED",
    targetResource: "operator_outbox",
    targetId: entry.id,
    afterState: { type: entry.type, amount: entry.amount, status, attempts, error },
  });
};

const stopOperatorDispatcher = startOperatorDispatcher({
  env,
  repo,
  audit: operatorAudit,
  log: (message, error) => console.error(`[admin-risk] ${message}`, error ?? ""),
});

async function startRiskConsumers(): Promise<Array<() => Promise<void>>> {
  const stops: Array<() => Promise<void>> = [];

  // Multi-account / shared-device cluster detection: on user.registered /
  // user.login, ask Auth which distinct accounts have used this device and, past
  // the prompt's threshold, flag the whole cluster.
  stops.push(
    await bus.subscribe(
      async (envelope) => {
        const p = envelope.payload as { deviceId?: string };
        try {
          await detectMultiAccountCluster(p.deviceId, {
            repo,
            usersForDevice: (deviceId) => authApi.getUserIdsForDevice(deviceId),
            newId: randomUUID,
            log: (m) => console.warn(`[admin-risk] ${m}`),
          });
        } catch (err) {
          // rethrown so the bus retries / dead-letters instead of dropping a cluster alert
          console.error("[admin-risk] shared_device scan failed", err);
          throw err;
        }
      },
      ["user.registered", "user.login"],
      { group: "admin-risk-consumers", consumer: `admin-risk-${process.pid}`, maxRetries: 5, blockMs: 5000 },
    ),
  );

  // abnormal_win: flag bets that cash out at or above the configured
  // multiplier threshold (risk config key `abnormal_win_multiplier_min`,
  // absent => 20x). (See 05_SERVICE_LOGIC.md.)
  const abnormalWinThreshold = async (): Promise<number> => {
    const v = await repo.getConfig("abnormal_win_multiplier_min");
    return typeof v === "number" && v > 0 ? v : 20;
  };
  stops.push(
    await bus.subscribe(
      async (envelope) => {
        const p = envelope.payload as { userId: string; roundId: string; betId: string; multiplier: string; status: string };
        if (p.status !== "cashed_out") return;
        const threshold = await abnormalWinThreshold();
        const m = Number(p.multiplier);
        if (Number.isFinite(m) && m >= threshold) {
          await repo.createFlag({
            id: randomUUID(),
            userId: p.userId,
            type: "abnormal_win",
            details: { betId: p.betId, roundId: p.roundId, multiplier: String(p.multiplier), threshold },
          });
        }
      },
      ["bet.settled"],
      { group: "admin-risk-consumers", consumer: `admin-risk-${process.pid}`, maxRetries: 5, blockMs: 5000 },
    ),
  );

  // Opt-in settlement notification mirror. The game service publishes these
  // after its wallet transaction commits; the outbox never drives a balance.
  if (operatorBridgeEnabled(env)) {
    stops.push(
      await bus.subscribe(
        async (envelope) => {
          await enqueueOperatorCallbackForEvent(
            { env, repo },
            { type: envelope.type, payload: envelope.payload as Record<string, unknown> },
          );
        },
        ["bet.placed", "bet.settled"],
        { group: "admin-risk-operator", consumer: `admin-risk-operator-${process.pid}`, maxRetries: 5, blockMs: 5000 },
      ),
    );
  }

  return stops;
}

const app = await buildAdminService({ env, repo, redis, bus, publish });
let stopConsumers: Array<() => Promise<void>> = [];

await seedSuperAdmin(repo, env, app.log);

try {
  stopConsumers = await startRiskConsumers();
  await app.listen({ port: env.PORT, host: process.env.HOST ?? "0.0.0.0" });
} catch (e) {
  app.log.fatal(e, "admin-risk failed to start");
  await stopOperatorDispatcher();
  for (const s of stopConsumers) await s();
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
  process.exit(1);
}

const stop = async (): Promise<void> => {
  await stopOperatorDispatcher();
  for (const s of stopConsumers) await s();
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
};

process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

export type { AdminRiskEnv } from "./env.js";
export { adminRiskEnvSchema } from "./env.js";
export { buildAdminService, type AdminAppBuildOptions } from "./app.js";