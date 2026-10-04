import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { buildVipService } from "../../services/vip/src/app.js";
import { PgVipRepository } from "../../services/vip/src/repo.js";

/**
 * The VIP rakeback claim, driven end to end against real money.
 *
 * `POST /v1/vip/rakeback/claim` pays a player real money, and until now **no test had
 * ever executed it**. Its repository method was covered -- the unique idempotency key
 * and an 8-way concurrent-claim test -- which is exactly what made the gap easy to
 * miss: the layer beneath was well tested and the layer that pays was not.
 *
 * This is the second route `scripts/money-route-check.sh` refuses to pretend is
 * covered, because "claim" appears in the corpus for unrelated reasons. Here is the
 * coverage it was waiting for.
 *
 * The chain is real throughout: a real wallet with the double-entry ledger, the real
 * vip service, and the same HTTP wallet client production wires. Assertions are on
 * `wallets.balance`, because a 200 says the route agreed, and only the ledger says the
 * player was paid.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dwallet` : "";
const VIP_DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dvip` : "";
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!DATABASE_URL || !VIP_DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

function expectMoney(actual: string, expected: string, label: string): void {
  expect(new Decimal(actual).toFixed(8), `${label}: expected ${expected}, wallet holds ${actual}`).toBe(
    new Decimal(expected).toFixed(8),
  );
}

let pool: Pool;
let vipPool: Pool;
let redis: Redis;
let wallet: WalletService;
let vipUrl: string;
let closeVip: () => Promise<void>;

const USER = "33333333-3333-4333-8333-333333333333";

async function storedBalance(): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM wallets WHERE user_id = $1", [USER],
  );
  return rows[0]?.balance ?? "";
}

/** Report settled wagers the way the game service does after a round settles. */
async function reportActivity(wagered: string, rakeback: string): Promise<void> {
  const res = await fetch(`${vipUrl}/internal/vip/activity`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
    body: JSON.stringify({ userId: USER, wageredAmount: wagered, rakebackAmount: rakeback }),
  });
  expect(res.status, `activity report failed: ${await res.clone().text()}`).toBeLessThan(300);
}

async function claim(): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${vipUrl}/v1/vip/rakeback/claim`, {
    method: "POST",
    // a body is required when the content-type says JSON; a client sends {} or omits
    // the header, and the previous version of this sent neither
    headers: { "content-type": "application/json", "x-user-id": USER },
    body: JSON.stringify({}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
  vipPool = new Pool({ connectionString: VIP_DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: 3000, DATABASE_URL, REDIS_URL, SERVICE_TOKEN, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(pool),
    redis,
    ledger: new DoubleEntryLedger(pool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const wAddr = wallet.server.address();
  const walletUrl = `http://127.0.0.1:${typeof wAddr === "object" && wAddr ? wAddr.port : 0}`;
  (globalThis as Record<string, string>).__walletUrl = walletUrl;

  // the same wallet client production builds for the vip service
  const walletClient = {
    credit: async (input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }) => {
      const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
        body: JSON.stringify(input),
      });
      const body = (await res.json().catch(() => ({}))) as { data?: { balance?: string }; error?: { message?: string } };
      return res.ok ? { balance: body.data?.balance ?? "0", ok: true } : { ok: false, message: body.error?.message ?? "credit failed" };
    },
  };

  const vipEnv = {
    NODE_ENV: "test", PORT: 0, DATABASE_URL: VIP_DATABASE_URL, REDIS_URL, SERVICE_TOKEN,
    WALLET_URL: walletUrl, LOG_LEVEL: "silent",
  };

  const app = await buildVipService({
    env: vipEnv as never,
    repo: new PgVipRepository(vipPool) as never,
    wallet: walletClient as never,
    publish: async () => undefined,
  });
  const addr = await app.listen({ port: 0, host: "127.0.0.1" });
  vipUrl = `http://127.0.0.1:${addr.split(":").pop()}`;
  closeVip = async () => { await app.close(); };
}, 90_000);

afterAll(async () => {
  await closeVip?.().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await vipPool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await vipPool.query("DELETE FROM rakeback_claims");
  await vipPool.query("DELETE FROM vip_progress");
  await vipPool.query("DELETE FROM vip_tier_history");
  await wallet.handleUserRegistered({ userId: USER });
});

describe("the VIP rakeback claim, against real money", () => {
  it("pays accrued rakeback into the wallet", async () => {
    await reportActivity("100.00000000", "5.00000000");
    const before = await storedBalance();

    const { status, body } = await claim();
    expect(status, JSON.stringify(body)).toBe(200);

    const claimed = (body.data as { claimed?: string } | undefined)?.claimed ?? "0";
    expectMoney(await storedBalance(), new Decimal(before).plus(claimed).toFixed(8), "balance after the claim");
    expect(new Decimal(claimed).gt(0)).toBe(true);

    // and the accrual is cleared, so it cannot be claimed twice
    const { rows } = await vipPool.query<{ accrued: string }>(
      "SELECT rakeback_accrued::text AS accrued FROM vip_progress WHERE user_id = $1", [USER],
    );
    expect(new Decimal(rows[0]?.accrued ?? "0").toFixed(8)).toBe("0.00000000");
  }, 30_000);

  it("refuses when there is nothing accrued, rather than paying zero", async () => {
    const { status } = await claim();
    expect(status).toBe(422);
    expectMoney(await storedBalance(), "0.00000000", "balance after an empty claim");
  }, 30_000);

  it("pays a second claim at the same accrued level", async () => {
    /**
     * The defect this suite exists to find.
     *
     * The wallet idempotency key is `rakeback:${userId}:${accrued}`, derived from the
     * *accrued amount* rather than from the claim. So a player who claims 5.00, accrues
     * another 5.00 and claims again presents a key the wallet has already seen. The
     * wallet replays -- correctly, that is what idempotency means -- and returns
     * success without moving money. The route then zeroes the accrual regardless and
     * returns 200 claiming the money was paid.
     *
     * The player sees a successful payout, their accrual is wiped, and nothing arrives.
     */
    await reportActivity("100.00000000", "5.00000000");
    const first = await claim();
    expect(first.status).toBe(200);
    const afterFirst = await storedBalance();
    expect(new Decimal(afterFirst).gt(0)).toBe(true);

    // accrue exactly the same amount again, so the derived key repeats
    await reportActivity("100.00000000", "5.00000000");
    const second = await claim();

    const afterSecond = await storedBalance();
    if (second.status === 200 && new Decimal(afterSecond).eq(new Decimal(afterFirst))) {
      // the dangerous shape: reported success, nothing paid
      throw new Error(
        `second claim returned 200 and told the player they were paid ` +
          `${(second.body.data as { claimed?: string } | undefined)?.claimed ?? "?"}, ` +
          `but the balance is unchanged at ${afterSecond}`,
      );
    }
    expect(new Decimal(afterSecond).gt(new Decimal(afterFirst))).toBe(true);
  }, 30_000);
});