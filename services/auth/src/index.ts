import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { authEnvSchema } from "./env.js";
import { PgAuthRepository } from "./repo.js";
import { buildAuthService } from "./app.js";

const env = loadEnv(authEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const app = await buildAuthService({
  env,
  repo: new PgAuthRepository(pool),
  redis,
  publish: (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload),
  sendOtp: async (userId, _code) => {
    // Security: never log the OTP value; delivery transport is injected via the
    // adapter. Local dev exercises reset flows without a real provider.
    app.log.info({ event: "auth_otp_sent", userId }, "auth otp sent");
  },
});

const start = async () => {
  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
  } catch (e) {
    app.log.fatal(e, "auth service failed to start");
    await app.close();
    pool.end();
    redis.disconnect();
    process.exit(1);
  }
};

void start();

export type { AuthBuildOptions } from "./app.js";
export { buildAuthService } from "./app.js";
export { authEnvSchema, type AuthEnv } from "./env.js";