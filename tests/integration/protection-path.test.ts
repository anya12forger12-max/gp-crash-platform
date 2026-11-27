import { randomUUID } from "node:crypto";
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
    // Exclusion fails closed when Auth cannot revoke sessions; this suite has
    // no Auth service, so stand in for the idempotent logout-all call.
    fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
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
  await poolFor("tournaments").query("TRUNCATE tournament_entries, tournaments RESTART IDENTITY CASCADE").catch(() => undefined);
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
      // System accounts are unique per (type, currency) now: reusing the
      // canonical row is the point of the invariant, not an obstacle to this
      // unbalanced-journal probe.
      const account = await client.query<{ id: string }>(
        `INSERT INTO ledger_accounts (user_id, account_type, currency, balance)
         VALUES (NULL, 'PLATFORM_REVENUE', 'COIN', 0)
         ON CONFLICT (account_type, currency) WHERE user_id IS NULL DO NOTHING
         RETURNING id`,
      );
      const accountId = account.rows[0]?.id ?? (
        await client.query<{ id: string }>(
          `SELECT id FROM ledger_accounts
            WHERE user_id IS NULL AND account_type = 'PLATFORM_REVENUE' AND currency = 'COIN'`,
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO journal_lines (journal_entry_id, account_id, amount)
         VALUES ($1, $2, 5)`,
        [entry.rows[0]!.id, accountId],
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

/**
 * A tournament prize, paid for real.
 *
 * The tournaments unit tests inject a fake wallet, so the settlement path has
 * never touched the real one. That is the same blind spot as everything else in
 * this file, and it matters more here than for a badge: a prize payout is a
 * `credit` with `type: "payout"`, and the wallet's journal reference for it is
 * `prizeReference(...)` — an opaque string derived from the tournament and the
 * player. That string is exactly what could not be recorded while
 * `journal_entries.reference_id` was a uuid, and nothing but a real payment
 * would have discovered it.
 */
describe("a tournament prize, settled through the real wallet", () => {
  async function stageTournament(): Promise<{ userId: string; code: string }> {
    const { buildTournamentsService } = await import("../../services/tournaments/src/app.js");
    const { PgTournamentsRepository } = await import("../../services/tournaments/src/repo.js");
    const { tournamentsEnvSchema } = await import("../../services/tournaments/src/env.js");
    const bus = { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined };

    const app = await buildTournamentsService({
      env: tournamentsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3014",
        DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dtournaments`,
        REDIS_URL: REDIS_URL!, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
        ENTRY_FEE_CAP: "100.00000000",
        PRIZE_TO_STAKE_MINIMUM: 0.5,
        WALLET_URL: walletUrl!,
        RESPONSIBLE_GAMING_URL: rgUrl!,
      }),
      repo: new PgTournamentsRepository(poolFor("tournaments")),
      bus: bus as never,
    } as never);

    const headers = { "content-type": "application/json", "x-service-token": SERVICE };
    const players = [
      "cccccccc-3333-4333-8333-cccccccc3333",
      "dddddddd-4444-4444-8444-dddddddd4444",
    ];
    for (const [i, u] of players.entries()) {
      await wallet!.handleUserRegistered({ userId: u });
      const funded = await fetch(`${walletUrl!}/internal/wallet/credit`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": SERVICE },
        body: JSON.stringify({
          userId: u, amount: "100.00000000", type: "deposit", referenceType: "payment",
          // literal uuids, not a template: reference_id is a uuid column and a
          // malformed one fails deep inside the query rather than at validation
          referenceId: ["55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666"][i]!,
          idempotencyKey: `cup-fund-${i}`,
        }),
      });
      expect(funded.status, `funding ${u}`).toBe(200);
    }

    const created = await app.inject({
      method: "POST", url: "/internal/tournaments", headers,
      payload: {
        code: "real-cup", name: "Real Cup", entryFee: "10.00000000",
        maxEntries: 10, payoutLadder: ["0.6", "0.4"],
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(created.statusCode).toBe(201);

    // two entrants; each pays a real entry fee
    for (const u of players) {
      const entered = await app.inject({
        method: "POST", url: "/v1/tournaments/real-cup/enter",
        headers: { "x-user-id": u },
        payload: {},
      });
      expect(entered.statusCode, `entry for ${u}`).toBe(200);
    }
    return { userId: players[0]!, code: "real-cup" };
  }

  it("pays the ladder out of the real fee money", async () => {
    const t = await stageTournament();

    // record some play so there is a ranking to pay
    const { PgTournamentsRepository } = await import("../../services/tournaments/src/repo.js");
    const repo = new PgTournamentsRepository(poolFor("tournaments"));
    const tRow = (await repo.findByCode(t.code))!;
    const standings = await repo.standingsFor(tRow.id, 10);
    for (const [i, s] of standings.entries()) {
      await repo.recordPlay({
        eventId: randomUUID(),
        tournamentId: tRow.id, userId: s.userId,
        winnings: i === 0 ? "500.00000000" : "50.00000000", bestMultiplier: i === 0 ? "5" : "1.5",
      });
    }
    // ask the repository who actually won, rather than assuming an ordering: the
    // ranking is by winnings, so the winner is not necessarily the first entrant
    const ranked = await repo.standingsFor(tRow.id, 10);
    const winner = ranked[0]!.userId;
    await poolFor("tournaments").query(`UPDATE tournaments SET status = 'finished' WHERE code = $1`, [t.code]);

    const { buildTournamentsService } = await import("../../services/tournaments/src/app.js");
    const { tournamentsEnvSchema } = await import("../../services/tournaments/src/env.js");
    const bus = { publish: async () => undefined, subscribe: async () => async () => undefined, close: async () => undefined };
    const settler = await buildTournamentsService({
      env: tournamentsEnvSchema.parse({
        NODE_ENV: "test", PORT: "3014",
        DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dtournaments`,
        REDIS_URL: REDIS_URL!, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
        ENTRY_FEE_CAP: "100.00000000", PRIZE_TO_STAKE_MINIMUM: 0.5,
        WALLET_URL: walletUrl!, RESPONSIBLE_GAMING_URL: rgUrl!,
      }),
      repo: new PgTournamentsRepository(poolFor("tournaments")),
      bus: bus as never,
    } as never);

    const res = await settler.inject({
      method: "POST", url: "/internal/tournaments/real-cup/settle",
      headers: { "x-service-token": SERVICE },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.settled).toBe(true);
    expect(res.json().data.failures).toEqual([]);

    // the money really moved: the winner's balance is the fee they paid, less
    // the fee, plus their share of the 20 entry-fee pot
    const bal = await fetch(`${walletUrl!}/internal/wallet/${winner}`, {
      headers: { "x-service-token": SERVICE },
    });
    const data = (await bal.json()) as { data?: { wallet?: { balance?: string } } };
    // they paid a 10 entry fee and received 0.6 of the 20 pot, so they are ahead
    // of where they started; the loser kept only what they had after the fee
    // 100 funded, less the 10 entry fee, plus 0.6 of the 20 pot
    expect(Number(data.data?.wallet?.balance)).toBe(102);
    void t;
  });

  it("records the tournament prize in the double-entry ledger", async () => {
    // This asserted the *absence* of a journal entry and named that as the gap.
    // The gap is closed: every wallet movement now posts a balanced journal in
    // the same transaction as the balance it changes, so a prize is both paid
    // and accounted for.
    const { rows } = await poolFor("wallet").query(
      `SELECT count(*)::int AS n FROM journal_entries WHERE reference_id LIKE 'prize-%'`,
    );
    expect(rows[0]?.n).toBeGreaterThan(0);
  });
});

/**
 * The invariant, asserted for every movement type against the real database.
 *
 * "Every financial movement creates balanced journal lines" was aspirational for
 * everything except promotional bonuses: the generic debit and credit routes
 * updated a single balance and posted nothing, so the ledger could not reconcile
 * the money that actually moved. Both now post a journal in the same transaction
 * as the balance, and cross-check the two against each other before committing.
 *
 * Every assertion here reports the full ledger state on failure. That is
 * deliberate: the previous version of this block asserted on aggregate sums, and
 * a mismatch told you only that a number was wrong, not which accounts produced
 * it. Debugging that cost an entire round.
 */
describe("every movement is double entry", () => {
  const S = SERVICE;
  const U = "eeeeeeee-5555-4555-8555-eeeeeeee5555";
  const REF = "77777777-7777-4777-8777-777777777777";

  async function fresh(): Promise<void> {
    await poolFor("wallet").query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
    await poolFor("wallet").query(
      "TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE",
    );
    await wallet!.handleUserRegistered({ userId: U });
  }

  const post = (path: string, body: unknown) =>
    fetch(`${walletUrl!}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": S },
      body: JSON.stringify(body),
    });

  /** The journal for a reference, rendered so a failure prints something useful. */
  async function journalOf(ref: string): Promise<string> {
    const { rows } = await poolFor("wallet").query<{ account_type: string; amount: string }>(
      `SELECT la.account_type, l.amount::text AS amount
         FROM journal_entries e
         JOIN wallet.journal_lines l ON l.journal_entry_id = e.id
         JOIN wallet.ledger_accounts la ON la.id = l.account_id
        WHERE e.reference_id = $1
        ORDER BY la.account_type`,
      [ref],
    );
    if (rows.length === 0) return `${ref}: NO JOURNAL`;
    return `${ref}: ` + rows.map((r) => `${r.account_type}=${r.amount}`).join(" ");
  }

  async function expectBalanced(ref: string): Promise<void> {
    const described = await journalOf(ref);
    const { rows } = await poolFor("wallet").query<{ n: number; total: string }>(
      `SELECT count(l.id)::int AS n, COALESCE(sum(l.amount), 0)::text AS total
         FROM journal_entries e JOIN wallet.journal_lines l ON l.journal_entry_id = e.id
        WHERE e.reference_id = $1 GROUP BY e.id`,
      [ref],
    );
    expect(rows.length, `expected a journal for ${described}`).toBe(1);
    // two lines: the player and its contra
    expect(rows[0]!.n, `expected two lines in ${described}`).toBe(2);
    // and they net to zero, which is the entire property
    expect(Number(rows[0]!.total), `expected a balanced entry, got ${described}`).toBe(0);
  }

  async function balanceOf(accountType: string): Promise<number> {
    const { rows } = await poolFor("wallet").query<{ b: string }>(
      `SELECT COALESCE(sum(balance), 0)::text AS b FROM ledger_accounts WHERE account_type = $1`,
      [accountType],
    );
    return Number(rows[0]?.b ?? 0);
  }

  const fund = (amount: string, key: string) =>
    post("/internal/wallet/credit", {
      userId: U, amount, type: "deposit", referenceType: "payment",
      referenceId: REF, idempotencyKey: key,
    });

  it("journals a deposit against platform revenue", async () => {
    await fresh();
    const r = await fund("50.00000000", "de-post-0001");
    expect(r.status, await journalOf("de-post-0001")).toBe(200);
    await expectBalanced("de-post-0001");
  });

  it("journals a bet into escrow, and the escrow account holds the stake", async () => {
    await fresh();
    await fund("50.00000000", "be-funding-1");
    const r = await post("/internal/wallet/debit", {
      userId: U, amount: "20.00000000", type: "bet", referenceType: "bet",
      referenceId: null, idempotencyKey: "be-post-0001",
    });
    expect(r.status, await journalOf("be-post-0001")).toBe(200);
    await expectBalanced("be-post-0001");
    expect(await balanceOf("ESCROW_LOCK")).toBe(20);
  });

  it("journals a payout out of escrow, leaving the net in-flight position", async () => {
    await fresh();
    await fund("50.00000000", "po-funding-1");
    const bet = await post("/internal/wallet/debit", {
      userId: U, amount: "20.00000000", type: "bet", referenceType: "bet",
      referenceId: null, idempotencyKey: "po-bet-0001",
    });
    expect(bet.status, `funding bet: ${await journalOf("po-bet-0001")}`).toBe(200);
    const r = await post("/internal/wallet/credit", {
      userId: U, amount: "40.00000000", type: "payout", referenceType: "bet",
      referenceId: null, idempotencyKey: "po-post-0001",
    });
    expect(r.status, await journalOf("po-post-0001")).toBe(200);
    await expectBalanced("po-post-0001");
    // escrow is a NET position: a payout larger than the stake leaves it negative,
    // meaning the house owes players more than is in flight. The system still
    // nets to zero, which is the property that actually matters.
    expect(await balanceOf("ESCROW_LOCK")).toBe(-20);
  });

  it("journals a withdrawal back to the platform", async () => {
    await fresh();
    await fund("80.00000000", "wi-funding-1");
    const r = await post("/internal/wallet/debit", {
      userId: U, amount: "30.00000000", type: "withdrawal", referenceType: "payment",
      referenceId: "88888888-8888-4888-8888-888888888888", idempotencyKey: "wi-post-0001",
    });
    expect(r.status, await journalOf("wi-post-0001")).toBe(200);
    await expectBalanced("wi-post-0001");
  });

  it("journals a referral commission out of the affiliate pool", async () => {
    await fresh();
    await fund("10.00000000", "rc-funding-1");
    const r = await post("/internal/wallet/credit", {
      userId: U, amount: "5.00000000", type: "referral_commission", referenceType: "referral",
      referenceId: "99999999-9999-4999-8999-999999999999", idempotencyKey: "rc-post-0001",
    });
    expect(r.status, await journalOf("rc-post-0001")).toBe(200);
    await expectBalanced("rc-post-0001");
    // drawn from the affiliate pool, not revenue: the money was already
    // earmarked as commission
    expect(await balanceOf("AFFILIATE_POOL")).toBe(-5);
  });

  it("keeps the ledger and the wallet read model in agreement", async () => {
    await fresh();
    for (const [i, amount] of ["10.00000000", "25.00000000", "5.00000000"].entries()) {
      const r = await fund(amount, `agree-00${i}`);
      expect(r.status, `deposit ${i}: ${await journalOf(`agree-00${i}`)}`).toBe(200);
    }
    const { rows } = await poolFor("wallet").query<{ w: string; l: string | null }>(
      `SELECT w.balance::text AS w,
              (SELECT balance::text FROM ledger_accounts
                WHERE user_id = w.user_id AND account_type = 'USER_MAIN') AS l
         FROM wallets w WHERE w.user_id = $1`,
      [U],
    );
    expect(Number(rows[0]?.w), `wallet=${rows[0]?.w} ledger=${rows[0]?.l}`).toBe(40);
    expect(Number(rows[0]?.l), `wallet=${rows[0]?.w} ledger=${rows[0]?.l}`).toBe(40);
  });

  it("refuses a movement rather than leaving the two models disagreeing", async () => {
    await fresh();
    await fund("10.00000000", "drift-0001");
    // corrupt the ledger behind the service's back, exactly as an incomplete
    // migration or a manual fix would
    await poolFor("wallet").query(
      "UPDATE ledger_accounts SET balance = balance + 500 WHERE user_id = $1 AND account_type = 'USER_MAIN'",
      [U],
    );
    const r = await fund("1.00000000", "drift-0002");
    // the cross-check inside the transaction notices and aborts, rather than
    // compounding the drift into a balance that looks right
    expect(r.status).toBe(500);
    const { rows } = await poolFor("wallet").query<{ b: string }>(
      "SELECT balance::text AS b FROM wallets WHERE user_id = $1", [U],
    );
    expect(Number(rows[0]?.b)).toBe(10);
  });

  it("never lets one player's idempotency key return another player's balance", async () => {
    await fresh();
    const other = "ffffffff-6666-4666-8666-ffffffff6666";
    await wallet!.handleUserRegistered({ userId: other });
    await fund("50.00000000", "idem-0001");

    // the same key, presented by a different player
    const r = await post("/internal/wallet/debit", {
      userId: other, amount: "1.00000000", type: "bet", referenceType: "bet",
      referenceId: null, idempotencyKey: "idem-0001",
    });
    expect(r.status).toBe(409);
    // and the other player was not credited or debited by someone else's key
    const { rows } = await poolFor("wallet").query<{ b: string }>(
      "SELECT balance::text AS b FROM wallets WHERE user_id = $1", [other],
    );
    expect(Number(rows[0]?.b)).toBe(0);
  });

  it("replays a repeated key without moving the money twice", async () => {
    await fresh();
    await fund("50.00000000", "replay-fund-1");
    for (let i = 0; i < 3; i++) {
      const r = await post("/internal/wallet/debit", {
        userId: U, amount: "10.00000000", type: "bet", referenceType: "bet",
        referenceId: null, idempotencyKey: "replay-bet-001",
      });
      expect(r.status, await journalOf("replay-bet-001")).toBe(200);
    }
    const { rows } = await poolFor("wallet").query<{ b: string }>(
      "SELECT balance::text AS b FROM wallets WHERE user_id = $1", [U],
    );
    expect(Number(rows[0]?.b)).toBe(40);
  });
});
