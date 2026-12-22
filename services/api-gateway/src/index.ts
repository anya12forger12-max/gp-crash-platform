import { Redis } from "ioredis";
import { loadEnv } from "@gp/config";
import { gatewayEnvSchema } from "./env.js";
import { buildGateway } from "./app.js";

const env = loadEnv(gatewayEnvSchema);

// maxRetriesPerRequest must be set: the rate limiter awaits commands inline on
// every request, so a Redis outage would otherwise queue promises forever and
// hang the gateway instead of failing fast.
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const app = await buildGateway({ env, redis });

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, "shutting down");
  try {
    await app.close();
    redis.disconnect();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, "error during shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

try {
  await app.listen({ port: env.PORT, host: process.env.HOST ?? "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { GatewayEnv } from "./env.js";
export { gatewayEnvSchema } from "./env.js";
export { buildGateway, type GatewayBuildOptions } from "./app.js";
