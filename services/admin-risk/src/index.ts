import { Redis } from "ioredis";
import pg from "pg";
import bcrypt from "bcryptjs";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { randomUUID } from "node:crypto";
import { adminRiskEnvSchema } from "./env.js";
import { PgAdminRiskRepository } from "./repo.js";
import { generateTotpSecret, totp } from "./totp.js";
import { buildAdminService, AuthInternalClient } from "./app.js";
import { detectMultiAccountCluster } from "./cluster.js";

const env = loadEnv(adminRiskEnvSchema);

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgAdminRiskRepository(pool);

const publish = <T extends string>(type: T, payload: Record<string, unknown>): Promise<unknown> => bus.publish(type as "config.updated", payload);

const authApi = new AuthInternalClient(env.AUTH_URL, env.SERVICE_TOKEN);

async function seedSuperAdmin(): Promise<void> {
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) return;
  const email = env.SEED_ADMIN_EMAIL.toLowerCase().trim();
  const existing = await repo.findByEmail(email);
  if (existing) return;
  const secret = generateTotpSecret();
  await repo.createAdmin({
    id: randomUUID(),
    email,
    passwordHash: await bcrypt.hash(env.SEED_ADMIN_PASSWORD, 10),
    role: "superadmin",
    totpSecret: secret,
  });
  // The provisioning URI + current code are logged once so the operator can
  // enroll their authenticator. The secret is stored in the DB; only the
  // QR-encoded otpauth URI is printed (logs are internal/VPN-only).
  const uri = `otpauth://totp/${encodeURIComponent(`GP Platform:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("GP-Platform")}`;
  console.log(`[admin-risk] seeded superadmin ${email}. Enroll your authenticator with:`);
  console.log(`[admin-risk]   uri: ${uri}`);
  console.log(`[admin-risk]   current code (valid ~30s): ${totp(secret)}`);
}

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

  return stops;
}

const app = await buildAdminService({ env, repo, redis, bus, publish });
let stopConsumers: Array<() => Promise<void>> = [];

await seedSuperAdmin();

try {
  stopConsumers = await startRiskConsumers();
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (e) {
  app.log.fatal(e, "admin-risk failed to start");
  for (const s of stopConsumers) await s();
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
  process.exit(1);
}

const stop = async (): Promise<void> => {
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