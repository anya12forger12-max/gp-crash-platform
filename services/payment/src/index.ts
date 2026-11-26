import { fetchWithTimeout, walletServiceToken } from "@gp/config";
import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { paymentEnvSchema } from "./env.js";
import { PgPaymentRepository } from "./repo.js";
import { buildPaymentService } from "./app.js";
import { processReversalOutbox } from "./reversal.js";

const env = loadEnv(paymentEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo = new PgPaymentRepository(pool);

const wallet = env.WALLET_URL
  ? {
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
            headers: { "content-type": "application/json", "x-service-token": walletServiceToken(env) },
            body: JSON.stringify(input),
          });
          return res.ok;
        } catch {
          return false;
        }
      },
      /**
       * USER_MAIN balance for withdrawal risk scoring. Throws on any failure: the
       * caller must refuse the withdrawal rather than score against a placeholder.
       */
      getBalance: async (userId: string): Promise<string> => {
        const res = await fetchWithTimeout(
          `${env.WALLET_URL}/internal/wallet/balances/${encodeURIComponent(userId)}`,
          { headers: { "x-service-token": walletServiceToken(env) } },
        );
        if (!res.ok) throw new Error(`wallet balance lookup failed: ${res.status}`);
        const body = (await res.json()) as { data?: { balance?: unknown } };
        if (typeof body.data?.balance !== "string") {
          throw new Error("wallet balance response missing balance");
        }
        return body.data.balance;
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
        idempotencyKey: string;
      }): Promise<{ ok: boolean; code?: string; message?: string }> => {
        try {
          const res = await fetchWithTimeout(`${env.WALLET_URL}/internal/wallet/debit`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": walletServiceToken(env) },
            body: JSON.stringify(input),
          });
          if (res.ok) return { ok: true };
          const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
          return { ok: false, code: body.error?.code ?? "WALLET_ERROR", message: body.error?.message };
        } catch (err) {
          return { ok: false, code: "WALLET_UNAVAILABLE", message: err instanceof Error ? err.message : "wallet unreachable" };
        }
      },
    }
  : null;

/**
 * The provider payout rail. Marking a withdrawal `approved` without calling it
 * left an obligation on the books that no bank or chain ever saw. The adapter
 * receives a stable idempotency key, so a retry after a partial failure is a
 * no-op at the provider instead of a second transfer.
 */
const payout = env.PAYOUT_API_URL
  ? {
      send: async (input: {
        paymentId: string;
        idempotencyKey: string;
        userId: string;
        method: "crypto" | "fiat";
        currency: string;
        amount: string;
        destination: Record<string, unknown> | null;
      }): Promise<{ ok: boolean; providerRef?: string; code?: string; message?: string }> => {
        try {
          const res = await fetchWithTimeout(env.PAYOUT_API_URL!, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-service-token": env.PAYOUT_API_TOKEN ?? walletServiceToken(env),
            },
            body: JSON.stringify(input),
          });
          const body = (await res.json().catch(() => ({}))) as {
            data?: { providerRef?: unknown };
            error?: { code?: string; message?: string };
          };
          const providerRef = body.data?.providerRef;
          if (res.ok) {
            return { ok: true, ...(typeof providerRef === "string" ? { providerRef } : {}) };
          }
          return {
            ok: false,
            code: body.error?.code ?? "PAYOUT_ERROR",
            message: body.error?.message ?? `payout provider returned ${res.status}`,
          };
        } catch (err) {
          return {
            ok: false,
            code: "PAYOUT_UNAVAILABLE",
            message: err instanceof Error ? err.message : "payout provider unreachable",
          };
        }
      },
    }
  : null;

const app = await buildPaymentService({
  env,
  repo,
  wallet,
  payout,
  publish: (type, payload) => bus.publish(type, payload),
});

/**
 * Retry durable withdrawal reversals. The request path already tries once; this
 * timer repairs wallets that were unavailable during the failure. Each attempt
 * leases due jobs and replays the same idempotency key, so a crash or duplicate
 * worker can never mint a second refund.
 */
const reversalTimer = setInterval(() => {
  void processReversalOutbox(repo, wallet).catch((err: unknown) => {
    app.log.error({ err }, "withdrawal reversal outbox pass failed");
  });
}, 5_000);
reversalTimer.unref();

const stop = async (): Promise<void> => {
  clearInterval(reversalTimer);
  await app.close();
  await pool.end();
  redis.disconnect();
  await bus.close();
};

process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "payment service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { PaymentEnv } from "./env.js";
export { paymentEnvSchema } from "./env.js";
export { buildPaymentService, type PaymentAppDeps } from "./app.js";
