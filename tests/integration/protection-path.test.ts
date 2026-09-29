import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { Redis } from "ioredis";

import { buildWalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { buildRewardsService } from "../../services/rewards/src/app.js";
import { PgRewardsRepository } from "../../services/rewards/src/repo.js";
import { rewardsEnvSchema } from "../../services/rewards/src/env.js";
import { buildResponsibleGamingService } from "../../services/responsible-gaming/src/app.js";
import { PgResponsibleGamingRepository } from "../../services/responsible-gaming/src/repo.js";
import { responsibleGamingEnvSchema } from "../../services/responsible-gaming/src/env.js";

/**
 * The protection path, with every service real.
 *
 * The rewards service's exclusion and loss-window lookups are HTTP calls to
 * another service. Every unit test injected a fake for that dependency, which is
 * correct for unit tests and completely blind to the most damaging possible
 * defect: **calling a URL that does not exist.**
 *
 * And that is exactly what happened. Both services called
 * `/v1/responsible-gaming/exclusions/<userId>` and `/limits/<userId>`, while the
 * responsible-gaming service mounts them at `/v1/player/exclusions` and
 * `/v1/player/limits` and takes the user from a header. So in production every
 * exclusion check was a 404 read as "not excluded" -- a protection control
 * silently inert, the worst kind of failure because it looks healthy -- and every
 * loss-window read was null, which with a monetary claim meant a 503 for all of
 * them.
 *
 * A fake cannot catch that, because a fake answers whatever it is asked. Only a
 * real server on a real port returns 404 for a path it does not have. So this
 * file runs the real responsible-gaming service and the real rewards service and
 * lets them talk to each other over real HTTP, and asserts a claim is refused
 * for a genuinely self-excluded player.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE = "integration-service-token-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const PLAYER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";

// One pool per schema. Each service's repositories use unqualified table names
// and select their schema through the connection, so a single shared pool
// resolves "player_progress" against `public` and the query fails. That is the
// same search_path contract every service's .env.example documents.
// IT_DATABASE_URL already carries the wallet's search_path, so the base is
// derived by stripping whatever query is there -- appending a second "?" would
// produce a malformed connection string and silently lose the schema.
const BASE_DB = DATABASE_URL.split("?")[0]!;
const pools: Record<string, Pool> = {};
const poolFor = (schema: string): Pool => {
  pools[schema] ??= new Pool({
    connectionString: `${BASE_DB}?options=-csearch_path%3D${schema}`,
    max: 4,
  });
  return pools[schema]!;
};

let redis: Redis;
let rgApp: Awaited<ReturnType<typeof buildResponsibleGamingService>>["app"];
let rgUrl: string;
let rewards: Awaited<ReturnType<typeof buildRewardsService>>;
let wallet: Awaited<ReturnType<typeof buildWalletService>>;
let walletUrl: string;

async function serve(app: { listen: (o: { port: number; host: string }) => Promise<string> }): Promise<string> {
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return `http://127.0.0.1:${address.split(":").pop()}`;
}

beforeAll(async () => {
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  const bus = { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined };

  // ---- real responsible gaming ----
  // this builder returns { app } rather than the instance directly
  const rgBuilt = await buildResponsibleGamingService({
    env: responsibleGamingEnvSchema.parse({
      NODE_ENV: "test", PORT: "3012",
      DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dresponsible_gaming`,
      REDIS_URL, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
    }),
    repo: new PgResponsibleGamingRepository(poolFor("responsible_gaming")),
  });
  rgApp = rgBuilt.app;
  rgUrl = await serve(rgApp as never);

  // ---- real wallet, so the claim can be paid ----
  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: "3002",
      DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dwallet`,
      REDIS_URL, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(poolFor("wallet")),
    redis,
    // the real ledger, not a stand-in: without it the bonus route refuses by
    // design, which is exactly the wiring bug that shipped once already
    ledger: new DoubleEntryLedger(poolFor("wallet")),
  });
  walletUrl = await serve(wallet as never);

  // ---- real rewards, pointed at both ----
  rewards = await buildRewardsService({
    env: rewardsEnvSchema.parse({
      NODE_ENV: "test", PORT: "3013",
      DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Drewards`,
      REDIS_URL, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
      MONETARY_REWARDS_ENABLED: true,
      MAX_MONETARY_REWARD: "100.00000000",
      WALLET_URL: walletUrl,
      RESPONSIBLE_GAMING_URL: rgUrl,
    }),
    repo: new PgRewardsRepository(poolFor("rewards")),
    bus: bus as never,
  } as never);
}, 90_000);

afterAll(async () => {
  await rewards?.close().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await rgApp?.close().catch(() => undefined);
  for (const p of Object.values(pools)) await p.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  await poolFor("rewards").query("TRUNCATE player_progress, reward_claims RESTART IDENTITY CASCADE");
  await poolFor("responsible_gaming").query("TRUNCATE exclusions, limits RESTART IDENTITY CASCADE");
});

/** Mint a self-exclusion through the real service's own player route. */
async function selfExclude(userId: string): Promise<number> {
  const res = await fetch(`${rgUrl}/v1/player/exclusions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": userId },
    body: JSON.stringify({ type: "self_exclusion", reason: "integration test" }),
  });
  return res.status;
}

/** Reach a milestone so the money gates, not the milestone, are under test. */
async function reachMilestone(userId: string): Promise<void> {
  await poolFor("rewards").query(
    `INSERT INTO player_progress (user_id, bets_placed) VALUES ($1, 50)`,
    [userId],
  );
  await poolFor("rewards").query(
    `INSERT INTO reward_definitions
       (code, name, kind, metric, target, amount, repeatable, active)
     VALUES ('cash-it', 'Cash', 'monetary', 'bets_placed', 1, 10, false, true)
     ON CONFLICT (code) DO UPDATE SET amount = 10, active = true`,
  );
}

const asPlayer = (u = PLAYER) => ({ "x-user-id": u }) as Record<string, string>;

describe("the protection path, over real HTTP between real services", () => {
  it("the rewards service reaches the routes the responsible-gaming service actually serves", async () => {
    // The regression guard, stated as directly as it can be. A claim must not be
    // 503'ing because the dependency 404s, and it must not be *silently* allowed
    // either.
    await reachMilestone(PLAYER);
    const clean = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    // a clean player with money enabled and a reachable RG service gets a real
    // decision, not an outage
    expect(clean.statusCode).toBe(200);
  });

  it("refuses a claim to a genuinely self-excluded player", async () => {
    await reachMilestone(PLAYER);
    expect(await selfExclude(PLAYER)).toBe(201);

    const res = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    // this is the assertion the fake could never have produced: the exclusion was
    // written by the real service, read back by the real rewards service, over a
    // real URL that really exists
    expect(res.statusCode).toBe(409);
    expect(res.json().error?.message).toMatch(/excluded/i);
  });

  it("does not treat a lapsed cooling-off period as an exclusion", async () => {
    await reachMilestone(PLAYER);
    // a cooling-off period that ended yesterday must not block a claim today, or
    // the fix would over-block exactly as badly as the bug over-allowed
    await poolFor("responsible_gaming").query(
      `INSERT INTO exclusions
         (id, user_id, exclusion_type, reason, starts_at, ends_at, set_by, created_at)
       VALUES (gen_random_uuid(), $1, 'cooling_off', 'test', now() - interval '2 days', now() - interval '1 day', 'player', now())`,
      [PLAYER],
    );
    const res = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("pays a real bonus balance through the real wallet's ledger route", async () => {
    await reachMilestone(PLAYER);
    await wallet.handleUserRegistered({ userId: PLAYER });

    const res = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    expect(res.statusCode).toBe(200);

    // the reward landed in the bonus account, not the withdrawable one: a reward
    // paid into the main balance would be a route around the deposit limit
    const balances = await fetch(`${walletUrl}/internal/wallet/balances/${PLAYER}`, {
      headers: { "x-service-token": SERVICE },
    });
    expect(balances.status).toBe(200);
    const data = (await balances.json()) as { data?: { bonus?: string; balance?: string } };
    expect(Number(data.data?.bonus)).toBe(10);
    expect(Number(data.data?.balance)).toBe(0);
  });

  it("refuses a second claim of the same reward", async () => {
    await reachMilestone(PLAYER);
    await wallet.handleUserRegistered({ userId: PLAYER });
    const first = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    const second = await rewards.inject({
      method: "POST", url: "/v1/rewards/claim", headers: asPlayer(), payload: { rewardCode: "cash-it" },
    });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
  });
});


/**
 * The ledger's invariants, asserted against the database that enforces them.
 *
 * The wallet's own ledger tests run against a fake pool, which is right for
 * testing the ledger's logic and useless for testing the schema. Two of the three
 * invariants that make double entry safe do not live in TypeScript at all: they
 * are CHECK constraints and a deferred trigger in Postgres. A fake pool cannot
 * have them, which is why `check_ledger_balance_non_negative` could forbid a
 * contra account from going negative and every bonus payout could fail while all
 * of the unit tests stayed green.
 */
describe("the ledger invariants, in the database", () => {
  const S = SERVICE;

  it("refuses to drive a player's balance below zero", async () => {
    // the invariant that actually protects players: their withdrawable and bonus
    // balances are liabilities and cannot go negative
    const r = await fetch(`${walletUrl}/internal/wallet/credit`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": S },
      body: JSON.stringify({
        userId: PLAYER, amount: "20.00000000", type: "deposit",
        referenceType: "payment", referenceId: "11111111-1111-4111-8111-111111111111",
        idempotencyKey: "inv-deposit-1",
      }),
    });
    expect(r.status).toBe(200);
    await wallet.handleUserRegistered({ userId: PLAYER });
    const spend = await fetch(`${walletUrl}/internal/wallet/debit`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": S },
      body: JSON.stringify({
        userId: PLAYER, amount: "999.00000000", type: "withdrawal",
        referenceType: "bet", referenceId: "22222222-2222-4222-8222-222222222222",
        idempotencyKey: "inv-debit-1",
      }),
    });
    expect(spend.status).toBe(422);
  });

  it("allows a system contra account to go negative, which is what a contra is", async () => {
    // The counterpart to the check above. Paying a bonus drives PLATFORM_REVENUE
    // negative; a blanket non-negative rule made that impossible and silently
    // meant the rewards programme could never pay anybody.
    const res = await fetch(`${walletUrl}/internal/wallet/credit-bonus`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": S },
      body: JSON.stringify({ userId: PLAYER, amount: "5.00000000", rewardId: "contra-probe", reason: "probe" }),
    });
    expect(res.status).toBe(200);
    const { rows } = await poolFor("wallet").query(
      `SELECT COALESCE(SUM(balance), 0)::text AS balance
         FROM ledger_accounts WHERE account_type = 'PLATFORM_REVENUE' AND user_id IS NULL`,
    );
    expect(Number(rows[0]?.balance)).toBeLessThan(0);
  });

  it("refuses a journal whose lines do not balance", async () => {
    // The deferred trigger, not application code, is what makes this true. An
    // entry with no lines at all sums to zero and is legitimately balanced, so
    // the probe has to post a real unbalanced line -- which is exactly what a
    // careless posting looks like.
    const db = poolFor("wallet");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const entry = await client.query<{ id: string }>(
        `INSERT INTO journal_entries (id, reference_type, reference_id, description)
         VALUES (gen_random_uuid(), 'BAD', 'unbalanced-probe', 'should not commit')
         RETURNING id`,
      );
      const account = await client.query<{ id: string }>(
        `INSERT INTO ledger_accounts (user_id, account_type, currency, balance)
         VALUES (NULL, 'PLATFORM_REVENUE', 'COIN', 0) RETURNING id`,
      );
      await client.query(
        `INSERT INTO journal_lines (journal_entry_id, account_id, amount)
         VALUES ($1, $2, 5)`,
        [entry.rows[0]!.id, account.rows[0]!.id],
      );
      // the trigger is DEFERRABLE INITIALLY DEFERRED, so the violation surfaces
      // at commit rather than at insert
      await expect(client.query("COMMIT")).rejects.toThrow(/balance|journal/i);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("accepts a non-uuid reference, because references are causes and not rows", async () => {
    // reference_id is varchar(120) after 003. It was uuid before, which meant no
    // reward claim or tournament prize reference could ever be recorded.
    const { rows } = await poolFor("wallet").query(
      "SELECT data_type, character_maximum_length FROM information_schema.columns WHERE table_schema = 'wallet' AND table_name = 'journal_entries' AND column_name = 'reference_id'",
    );
    expect(rows[0]?.data_type).toBe("character varying");
    expect(Number(rows[0]?.character_maximum_length)).toBeGreaterThan(20);
  });
});
