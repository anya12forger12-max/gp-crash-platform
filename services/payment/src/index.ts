import { fetchWithTimeout } from "@gp/config";
import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { paymentEnvSchema } from "./env.js";
import { PgPaymentRepository } from "./repo.js";
import { buildPaymentService } from "./app.js";

const env = loadEnv(paymentEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgPaymentRepository(pool);

const wallet = env.WALLET_URL
  ? {
      balance: async (userId: string) => {
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL}/internal/wallet/balances/${userId}`, {
            headers: { "x-service-token": env.SERVICE_TOKEN },
          });
          if (!res.ok) return null;
          const body = (await res.json().catch(() => ({}))) as { data?: { balance?: string } };
          return typeof body.data?.balance === "string" ? body.data.balance : null;
        } catch {
          return null;
        }
      },
      credit: async (input: {
        userId: string;
        amount: string;
        type: string;
        referenceType: string;
        referenceId: string;
        idempotencyKey: string;
      }): Promise<boolean> => {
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
      /**
       * Debits, which withdrawals depend on.
       *
       * The wallet's reason travels back rather than being flattened to a boolean: a
       * withdrawal that cannot be taken has to say *why*, so the player is told their
       * balance is short instead of seeing a generic failure. Failures are reported as
       * `ok: false`, never swallowed as `true` -- an approval that believed it charged a
       * balance it never touched is how money leaves without leaving.
       */
      debit: async (input: {
        userId: string;
        amount: string;
        type: string;
        referenceType: string;
        referenceId: string;
        idempotencyKey: string;
      }): Promise<{ ok: boolean; code?: string; message?: string; replayed?: boolean }> => {
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL}/internal/wallet/debit`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": env.SERVICE_TOKEN },
            body: JSON.stringify(input),
          });
          if (res.ok) {
            // `replayed` distinguishes a movement this call posted from one
            // the wallet already had under the same idempotency key. A caller
            // must not release a debit it merely replayed.
            const body = (await res.json().catch(() => ({}))) as { data?: { replayed?: unknown } };
            return { ok: true, replayed: body.data?.replayed === true };
          }
          const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
          return { ok: false, code: body.error?.code ?? "WALLET_ERROR", message: body.error?.message };
        } catch (err) {
          return { ok: false, code: "WALLET_UNAVAILABLE", message: err instanceof Error ? err.message : "wallet unreachable" };
        }
      },
    }
  : null;

const app = await buildPaymentService({
  env,
  repo,
  wallet,
  publish: (type, payload) => bus.publish(type, payload),
});

const stop = async (): Promise<void> => {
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
  app.log.error({ err }, "payment service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { PaymentEnv } from "./env.js";
export { paymentEnvSchema } from "./env.js";
export { buildPaymentService, type PaymentAppDeps } from "./app.js";
