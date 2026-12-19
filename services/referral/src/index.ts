import { fetchWithTimeout } from "@gp/config";
import { Redis } from "ioredis";
import pg from "pg";
import { loadEnv } from "@gp/config";
import { EventBus } from "@gp/event-bus";
import { referralEnvSchema } from "./env.js";
import { RedisCreditLock } from "./credit-lock.js";
import { PgReferralRepository, type ReferralRepository } from "./repo.js";
import { attachReferral, buildReferralService } from "./app.js";
import { runBatchCredit } from "./batch.js";
import { commissionFor } from "./referral.js";

const env = loadEnv(referralEnvSchema);
const { PORT, DATABASE_URL } = env;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const bus = new EventBus(env.REDIS_URL);
const repo: ReferralRepository = new PgReferralRepository(pool);
// Shared across pods: an in-process queue alone cannot serialise a claim on
// one replica with a batch tick on another during a rolling deploy.
const creditLock = new RedisCreditLock(redis);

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

const AUTH_URL = env.AUTH_URL ?? "http://auth:3001";

const auth = {
  getUserIdsForDevice: async (deviceId: string): Promise<string[]> => {
    try {
      const res = await fetchWithTimeout(`${AUTH_URL}/internal/devices/${encodeURIComponent(deviceId)}/users`, {
        headers: { "x-service-token": env.SERVICE_TOKEN },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { devices?: Array<{ users?: string[] }> };
      return body.devices?.[0]?.users ?? [];
    } catch {
      return [];
    }
  },
};

const app = await buildReferralService({
  env,
  repo,
  wallet,
  auth,
  creditLock,
  publish: (type, payload) => bus.publish(type, payload),
});

/**
 * 05_SERVICE_LOGIC.md: "On `user.registered`: generate unique code; if
 * `referralCode` present, map relations... Self-referral rejected. Mapping is
 * permanent; never updated after creation."
 *
 * Auth already publishes the code on the event, so the referral service reacts
 * to that rather than being called synchronously during registration — a user
 * must never be blocked because the referral service is briefly unavailable.
 */
const stopAttaching = await bus.subscribe(
  async (envelope) => {
    const payload = envelope.payload as { userId?: string; referralCode?: string; deviceId?: string };
    if (!payload.userId) return;
    // every user gets a code, so they can share it immediately
    await repo.getOrCreateCode(payload.userId);
    if (!payload.referralCode) return;
    // call the same handler the internal route uses rather than looping back
    // over HTTP to ourselves; a throw here is retried by the bus and finally
    // dead-lettered, so a brief outage cannot silently drop a referral
    await attachReferral({
      userId: payload.userId,
      referralCode: payload.referralCode,
      deviceId: payload.deviceId,
    });
  },
  ["user.registered"],
  { group: "referral-attach", consumer: `referral-attach-${process.pid}`, maxRetries: 5, blockMs: 5000 },
);

/**
 * 05_SERVICE_LOGIC.md: "On `bet.settled`: for each referrer in chain,
 * `commission = amount × commission_percent`; insert row; batch-credit via
 * Wallet on interval; mark `credited`."
 *
 * The insert is what makes this durable — it is keyed UNIQUE(bet_id, referrer_id)
 * so a redelivered event cannot pay twice. Wallet credit happens on a batch
 * interval rather than inline, so a wallet outage cannot block the consumer and
 * lose the commission.
 */
const stopConsuming = await bus.subscribe(
  async (envelope) => {
    const payload = envelope.payload as {
      betId?: string;
      roundId?: string;
      userId?: string;
      amount?: string;
      status?: string;
    };
    if (!payload.betId || !payload.userId || !payload.amount) return;

    // A lost stake still wagered money and earns referral commission per
    // 05_SERVICE_LOGIC.md; only cancelled bets never settled.
    if (!payload.status || payload.status === "cancelled") return;

    const relations = await repo.listRelations(payload.userId);
    for (const relation of relations) {
      const amount = commissionFor(payload.amount, relation.commissionPercent);
      if (Number(amount) <= 0) continue;
      await repo.insertCommission({
        referrerId: relation.referrerId,
        referredId: relation.referredId,
        betId: payload.betId,
        roundId: payload.roundId ?? payload.betId,
        tierLevel: relation.tierLevel,
        amount,
      });
    }
  },
  ["bet.settled"],
  { group: "referral-consumers", consumer: `referral-${process.pid}`, maxRetries: 5, blockMs: 5000 },
);

/** Batch-credit accrued commission into referrers' spendable balances. */
const creditTimer = setInterval(() => {
  void (async () => {
    if (!wallet) return;
    try {
      // The key derivation and money total live in `batch.ts` so they are
      // testable: the inline version concatenated every commission id into a
      // key past the wallet's 128-char column from the third row on, and summed
      // money with JavaScript floats.
      await runBatchCredit(repo, wallet, creditLock);
    } catch (err) {
      app.log.error({ err }, "referral batch credit failed");
    }
  })();
}, 60_000);
creditTimer.unref();

const stop = async (): Promise<void> => {
  clearInterval(creditTimer);
  await stopConsuming();
  await stopAttaching();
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
  app.log.error({ err }, "referral service failed to start");
  redis.disconnect();
  process.exit(1);
}

export type { ReferralEnv } from "./env.js";
export { referralEnvSchema } from "./env.js";
export { buildReferralService, type ReferralAppDeps } from "./app.js";
