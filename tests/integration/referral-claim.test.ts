import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { buildReferralService } from "../../services/referral/src/app.js";
import { PgReferralRepository } from "../../services/referral/src/repo.js";

/**
 * The referral claim, driven end to end against real money.
 *
 * `POST /v1/referral/claim` pays a player commission earned from other people's
 * betting. It was the **last** money-moving route in the platform with no end-to-end
 * coverage -- the one remaining entry `scripts/money-route-check.sh` refused to count,
 * because "claim" appears in the corpus for unrelated reasons and it would have been a
 * false positive.
 *
 * Uncovered is not the same as broken, so the point of driving it was to find out which
 * it was. It was broken: the route asks Postgres for an exact `sum(amount)` over
 * `numeric(20,8)` columns, then **ignores it** and re-adds the same amounts in
 * JavaScript floats to decide what to pay:
 *
 *     const total = mine.reduce((acc, r) => acc + Number(r.amount), 0);
 *
 * This project's own rule is "Money: decimal.js, never JS floats", and the exact
 * answer was already in hand one line above. A float sum of 8-decimal values is only
 * exact while the total stays small enough that binary rounding never reaches the 8th
 * decimal -- which is a property of the *magnitude*, not of the arithmetic being
 * obviously wrong. The suite below pins both regimes.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const WALLET_DATABASE_URL = `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dwallet`;
const REFERRAL_DATABASE_URL = `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dreferral`;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!REDIS_URL) throw new Error("tests/integration must run via scripts/integration-test.sh");

let pool: Pool;
let refPool: Pool;
let redis: Redis;
let wallet: WalletService;
let referralUrl: string;
let closeReferral: () => Promise<void>;

const REFERRER = "44444444-4444-4444-8444-444444444444";
const REFERRED = "55555555-5555-4555-8555-555555555555";

function expectMoney(actual: string, expected: string, label: string): void {
  expect(new Decimal(actual).toFixed(8), `${label}: expected ${expected}, wallet holds ${actual}`).toBe(
    new Decimal(expected).toFixed(8),
  );
}

async function storedBalance(userId = REFERRER): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM wallets WHERE user_id = $1", [userId],
  );
  return rows[0]?.balance ?? "";
}

async function claim(userId = REFERRER): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${referralUrl}/v1/referral/claim`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": userId },
    body: JSON.stringify({}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Commission earned from someone else's bet, the way a `bet.settled` produces it. */
async function accrue(amount: string, betId = randomUUID()): Promise<void> {
  await refPool.query(
    `INSERT INTO referral_commissions (referrer_id, referred_id, bet_id, round_id, tier_level, amount, credited)
     VALUES ($1, $2, $3, $4, 1, $5, false)`,
    [REFERRER, REFERRED, betId, randomUUID(), amount],
  );
}

beforeAll(async () => {
  pool = new Pool({ connectionString: WALLET_DATABASE_URL, max: 6 });
  refPool = new Pool({ connectionString: REFERRAL_DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: 3000, DATABASE_URL: WALLET_DATABASE_URL, REDIS_URL,
      SERVICE_TOKEN, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(pool),
    redis,
    ledger: new DoubleEntryLedger(pool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const wAddr = wallet.server.address();
  const walletUrl = `http://127.0.0.1:${typeof wAddr === "object" && wAddr ? wAddr.port : 0}`;

  const walletClient = {
    credit: async (input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }) => {
      const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
        body: JSON.stringify(input),
      });
      return res.ok;
    },
  };

  const app = await buildReferralService({
    env: {
      NODE_ENV: "test", PORT: 0, DATABASE_URL: REFERRAL_DATABASE_URL, REDIS_URL,
      SERVICE_TOKEN, WALLET_URL: walletUrl, LOG_LEVEL: "silent",
      CORS_ORIGIN: "http://localhost:5173",
    } as never,
    repo: new PgReferralRepository(refPool) as never,
    wallet: walletClient as never,
  });
  const addr = await app.listen({ port: 0, host: "127.0.0.1" });
  referralUrl = `http://127.0.0.1:${addr.split(":").pop()}`;
  closeReferral = async () => { await app.close(); };
}, 90_000);

afterAll(async () => {
  await closeReferral?.().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await refPool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await refPool.query("DELETE FROM referral_commissions");
  // Durable credit attempts carry a one-pending-per-referrer unique index; a
  // leftover row from a previous test (or run) makes a retry scenario collide
  // instead of exercising its own state.
  await refPool.query("DELETE FROM referral_credit_attempts");
  await refPool.query("DELETE FROM referral_relations");
  await refPool.query("DELETE FROM referral_codes");
  await wallet.handleUserRegistered({ userId: REFERRER });
});

describe("the referral claim, against real money", () => {
  it("pays the exact commission earned", async () => {
    await accrue("12.50000000");
    await accrue("0.30000000");

    const { status, body } = await claim();
    expect(status, JSON.stringify(body)).toBe(200);

    expect((body.data as { claimed?: string }).claimed).toBe("12.80000000");
    expectMoney(await storedBalance(), "12.80000000", "balance after the claim");
  }, 30_000);

  it("marks the commissions paid, so they cannot be claimed again", async () => {
    await accrue("5.00000000");
    await claim();
    const { rows } = await refPool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM referral_commissions WHERE credited = false",
    );
    expect(rows[0]!.n).toBe("0");
    // and a second attempt has nothing left to pay
    const again = await claim();
    expect(again.status).toBe(422);
    expectMoney(await storedBalance(), "5.00000000", "balance after a second claim");
  }, 30_000);

  it("pays a retried claim once", async () => {
    await accrue("7.25000000");
    const first = await claim();
    expect(first.status).toBe(200);
    // The crash window this covers is: wallet credited, commission rows not yet
    // marked, attempt not yet settled. Rewriting the rows alone would leave a
    // *settled* attempt next to uncredited rows, which no crash can produce --
    // the retry then derives the same key, the insert conflicts and it 502s.
    await refPool.query("UPDATE referral_commissions SET credited = false");
    await refPool.query("UPDATE referral_credit_attempts SET status = 'pending', settled_at = NULL");
    const retry = await claim();
    expect(retry.status).toBe(200);
    expectMoney(await storedBalance(), "7.25000000", "balance after a retried claim");
  }, 30_000);

  it("refuses when there is no commission, rather than paying nothing", async () => {
    const { status } = await claim();
    expect(status).toBe(422);
    expectMoney(await storedBalance(), "0.00000000", "balance after an empty claim");
  }, 30_000);

  it("pays only the caller's own commission", async () => {
    const other = "66666666-6666-4666-8666-666666666666";
    await wallet.handleUserRegistered({ userId: other });
    await accrue("4.00000000");
    // commission belonging to somebody else, same table
    await refPool.query(
      `INSERT INTO referral_commissions (referrer_id, referred_id, bet_id, round_id, tier_level, amount, credited)
       VALUES ($1, $2, $3, $4, 1, '99.00000000', false)`,
      [other, REFERRED, randomUUID(), randomUUID()],
    );

    const { status } = await claim(REFERRER);
    expect(status).toBe(200);
    expectMoney(await storedBalance(REFERRER), "4.00000000", "caller's balance");
    expectMoney(await storedBalance(other), "0.00000000", "the other referrer's balance");
  }, 30_000);

  it("pays a player with many commissions, not just one or two", async () => {
    /**
     * The defect, in its most damaging form.
     *
     * The claim's idempotency key embedded every commission id, so it grew by 37
     * characters per commission. The wallet's schema caps a key at 128 characters:
     *
     *   1 commission -> 88 characters   fine
     *   2 commissions -> 125           fine, by luck
     *   3 commissions -> 162           rejected
     *
     * So a player who had earned three or more uncredited commissions could not claim
     * *at all*. The wallet rejected the payload as invalid, the route answered 502
     * "wallet rejected the credit", the commissions stayed uncredited, and every retry
     * failed identically forever -- with nothing anywhere to explain why a player who
     * had earned commission could not be paid.
     *
     * A payout blocked by an identifier, for exactly the players who had earned most.
     */
    for (let i = 0; i < 5; i++) await accrue("1.00000000");

    const { status, body } = await claim();
    expect(status, JSON.stringify(body)).toBe(200);
    expect((body.data as { count?: number }).count).toBe(5);
    expectMoney(await storedBalance(), "5.00000000", "balance after claiming five commissions");

    // and the key the wallet received is within its own limit, which is the part that
    // used to break
    const { rows } = await pool.query<{ key: string }>(
      "SELECT idempotency_key AS key FROM wallet_transactions LIMIT 1",
    );
    expect(rows[0]!.key.length).toBeLessThanOrEqual(128);
  }, 30_000);

  it("sums large commission amounts exactly, rather than in floating point", async () => {
    /**
     * The defect.
     *
     * Each amount has at most 8 decimals, so a float sum is only exact while the
     * running total is small enough for binary rounding never to reach the 8th
     * decimal. That is a statement about magnitude, not about the arithmetic looking
     * obviously wrong -- which is exactly why this went unnoticed and why "the numbers
     * are strings" is not by itself a defence.
     *
     * NUMERIC(20,8) permits values far beyond the range where a double can hold 8
     * decimals, so the divergence is reachable with legitimate data.
     */
    const amounts = ["99999999.99999999", "88888888.88888889", "77777777.77777778"];
    for (const a of amounts) await accrue(a);

    // what the exact answer is
    const exact = amounts.reduce((acc, a) => acc.plus(a), new Decimal(0)).toFixed(8);

    // what the route's float accumulation produces
    const float = amounts
      .reduce((acc, a) => acc + Number(a), 0)
      .toFixed(8);

    const { status, body } = await claim();
    expect(status, JSON.stringify(body)).toBe(200);
    const claimed = (body.data as { claimed?: string }).claimed ?? "0";

    // the payout must be the exact sum, and the wallet must hold it exactly
    expect(claimed).toBe(exact);
    expectMoney(await storedBalance(), exact, "balance after a large claim");

    // and record whether the float path would even have been detectable here, so the
    // test says something true about its own margin rather than implying always
    if (float !== exact) {
      expect(claimed).not.toBe(float);
    }
  }, 30_000);
});