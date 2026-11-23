import { fetchWithTimeout, walletServiceToken } from "@gp/config";
import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { vipEnvSchema } from "./env.js";
import { PgVipRepository } from "./repo.js";
import { buildVipService } from "./app.js";
import { rakebackFor } from "./vip.js";

const env = loadEnv(vipEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgVipRepository(pool);

const wallet = env.WALLET_URL
  ? {
      credit: async (input: {
        userId: string; amount: string; type: string;
        referenceType: string; referenceId: string; idempotencyKey: string;
      }): Promise<boolean> => {
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL}/internal/wallet/credit`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": walletServiceToken(env) },
            body: JSON.stringify(input),
          });
          return res.ok;
        } catch {
          return false;
        }
      },
    }
  : null;

const app = await buildVipService({ env, repo, wallet, publish: (t, p) => bus.publish(t, p) });

/**
 * Tier + rakeback follow settled bets: total wagered drives the tier, and rakeback
 * accrues on cash-outs at the account's current rate. It is only *accrued* here;
 * the balance moves when the player claims, so an outage never silently pays out.
 */
const stopConsuming = await bus.subscribe(
  async (envelope) => {
    const p = envelope.payload as { userId?: string; amount?: string; status?: string; multiplier?: string };
    if (!p.userId || p.status !== "cashed_out") return;
    const tiers = await repo.listTiers();
    if (tiers.length === 0) return;
    const existing = await repo.getProgress(p.userId);
    if (!existing) await repo.ensureProgress(p.userId, tiers[0]!.id);
    const { currentTier } = await import("./vip.js");
    const progress = (await repo.getProgress(p.userId))!;
    const tier = currentTier(tiers, progress.totalWagered);
    await repo.addWagered(p.userId, p.amount ?? "0");
    const rakeback = rakebackFor(p.amount ?? "0", tier.rakebackPercent);
    if (new (await import("decimal.js")).Decimal(rakeback).gt(0)) {
      await repo.addRakeback(p.userId, rakeback);
    }
  },
  ["bet.settled"],
  { group: "vip-consumers", consumer: `vip-${process.pid}`, maxRetries: 5, blockMs: 5000 },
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
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "vip service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { VipEnv } from "./env.js";
export { vipEnvSchema } from "./env.js";
export { buildVipService, type VipAppDeps } from "./app.js";
