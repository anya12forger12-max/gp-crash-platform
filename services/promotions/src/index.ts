import { fetchWithTimeout } from "@gp/config";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { promotionsEnvSchema } from "./env.js";
import { PgPromotionsRepository } from "./repo.js";
import { buildPromotionsService } from "./app.js";

/** Entry point. Env is validated before anything binds a port or opens a socket. */
const env = loadEnv(promotionsEnvSchema);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 20 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgPromotionsRepository(pool);

const wallet = env.WALLET_URL
  ? {
      creditBonus: async (input: { userId: string; amount: string; rewardId: string; reason: string }): Promise<{ ok: boolean; code?: string; message?: string }> => {
        if (!env.WALLET_URL) return { ok: false, code: "SERVICE_UNAVAILABLE", message: "wallet is not configured" };
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL.replace(/\/$/, "")}/internal/wallet/credit-bonus`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": env.SERVICE_TOKEN },
            body: JSON.stringify(input),
          });
          const body = (await res.json().catch(() => ({}))) as {
            success?: boolean;
            error?: { code?: string; message?: string };
          };
          if (res.status === 200 && body.success) return { ok: true };
          return {
            ok: false,
            code: body.error?.code ?? "SERVICE_UNAVAILABLE",
            message: body.error?.message ?? `wallet returned ${res.status}`,
          };
        } catch {
          return { ok: false, code: "SERVICE_UNAVAILABLE", message: "wallet request failed" };
        }
      },
    }
  : null;

const rg = env.RESPONSIBLE_GAMING_URL
  ? {
      check: async (userId: string, action: string, amount?: string) => {
        try {
          const res = await fetchWithTimeout(`${env.RESPONSIBLE_GAMING_URL}/v1/internal/check`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": env.SERVICE_TOKEN },
            body: JSON.stringify({ userId, action, amount }),
          });
          if (!res.ok) return { allowed: false, reason: "rg unavailable" };
          const data = (await res.json()) as { data?: { decision?: { allowed?: boolean; reason?: string } } };
          return { allowed: data.data?.decision?.allowed ?? false, reason: data.data?.decision?.reason };
        } catch {
          return { allowed: false, reason: "rg unavailable" };
        }
      },
    }
  : null;

const app = await buildPromotionsService({ env, repo, wallet, rg, publish: (t, p) => bus.publish(t as any, p) });

const stop = async (): Promise<void> => {
  app.log.info("shutting down promotions service");
  try {
    await app.close();
    await pool.end();
    await bus.close();
  } finally {
    process.exit(0);
  }
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());

try {
  await app.listen({ port: env.PORT, host: process.env.HOST ?? "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "promotions service failed to start");
  await pool.end().catch(() => undefined);
  await bus.close().catch(() => undefined);
  process.exit(1);
}

export type { PromotionsEnv } from "./env.js";
export { promotionsEnvSchema } from "./env.js";
export { buildPromotionsService, type PromotionsAppDeps } from "./app.js";
