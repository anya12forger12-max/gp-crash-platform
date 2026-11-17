import { fetchWithTimeout } from "@gp/config";
import { Redis } from "ioredis";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { promotionsEnvSchema } from "./env.js";
import { InMemoryPromotionsRepository } from "./repo.js";
import { buildPromotionsService } from "./app.js";

const env = loadEnv(promotionsEnvSchema);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new InMemoryPromotionsRepository();

const wallet = env.WALLET_URL
  ? {
      credit: async (input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }): Promise<boolean> => {
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL}/internal/wallet/credit`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": env.SERVICE_TOKEN },
            body: JSON.stringify(input),
          });
          return res.ok;
        } catch {
          return false;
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
  await app.close();
  redis.disconnect();
  await bus.close();
};
process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "promotions service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { PromotionsEnv } from "./env.js";
export { promotionsEnvSchema } from "./env.js";
export { buildPromotionsService, type PromotionsAppDeps } from "./app.js";
