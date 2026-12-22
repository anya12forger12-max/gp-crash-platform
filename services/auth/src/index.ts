import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { authEnvSchema } from "./env.js";
import { PgAuthRepository } from "./repo.js";
import { buildAuthService } from "./app.js";
import { buildOtpDelivery, otpSenderFromDelivery } from "./otp-delivery.js";

const env = loadEnv(authEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const app = await buildAuthService({
  env,
  repo: new PgAuthRepository(pool),
  redis,
  publish: (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload),
  // Production uses the configured webhook; local dev prints the code on stdout.
  // The service factory has the same default, but wiring it here makes the
  // production delivery path explicit at the composition root.
  sendOtp: otpSenderFromDelivery(buildOtpDelivery(env)),
});

const start = async () => {
  try {
    await app.listen({ port: PORT, host: process.env.HOST ?? "0.0.0.0" });
  } catch (e) {
    app.log.fatal(e, "auth service failed to start");
    await app.close();
    pool.end();
    redis.disconnect();
    process.exit(1);
  }
};

void start();

export type { AuthBuildOptions, OtpSender } from "./app.js";
export { buildAuthService } from "./app.js";
export { authEnvSchema, type AuthEnv } from "./env.js";