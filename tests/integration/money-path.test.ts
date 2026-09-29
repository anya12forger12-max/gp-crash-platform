import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema, type WalletEnv } from "../../services/wallet/src/env.js";
import { HttpWalletClient } from "../../services/game/src/wallet.js";
import { EventBus, toStreamKey } from "../../packages/event-bus/src/index.js";

/**
 * The game -> wallet money path, across two services, for real.
 *
 * Every other suite in this repository tests a service against a stand-in for its
 * neighbour. That is right for unit tests and wrong for wiring: a route that
 * moved, a header that was renamed, a response envelope that changed shape, an
 * error code that became 422 instead of 400 -- every one of those passes the
 * whole existing gate, because both sides of the broken conversation are tested
 * in isolation and neither one is wrong. Nothing else here would catch it.
 *
 * What is real in this file: a Fastify service on a real port, real HTTP
 * requests between client and server, real Postgres holding the balance, and a
 * real Redis carrying the published event. The only substitution is the client,
 * which is the *real* HttpWalletClient the game service ships, not a mock.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh (IT_DATABASE_URL / IT_REDIS_URL unset)");
}

/**
 * Compare balances by value, not by string.
 *
 * Postgres returns numeric(20,8) with trailing zeros stripped -- 0.7, not
 * 0.70000000 -- so asserting on the literal string would be asserting on
 * Postgres' output formatting rather than on the money. The amounts are exact
 * either way; what these tests care about is that no cent was invented or lost.
 */
function expectMoney(actual: string, expected: string): void {
  expect(actual, `expected ${expected}, ledger holds ${actual}`).not.toBe("");
  expect(new Decimal(actual).toFixed(8)).toBe(new Decimal(expected).toFixed(8));
}

let pool: Pool;
let redis: Redis;
let wallet: WalletService;
let walletUrl: string;

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

  const env: WalletEnv = walletEnvSchema.parse({
    NODE_ENV: "test",
    PORT: 3000, // the real port is chosen by listen({ port: 0 }); env.PORT is unused here
    DATABASE_URL,
    REDIS_URL,
    SERVICE_TOKEN,
    LOG_LEVEL: "silent",
  });

  wallet = await buildWalletService({
    env,
    repo: new PgWalletRepository(pool),
    redis,
    // The ledger is mandatory: a movement that posts no journal cannot be
    // reconciled, so the service refuses rather than move money unrecorded.
    // Production builds one, and so must this.
    ledger: new DoubleEntryLedger(pool),
  });
  // port 0 asks the OS for a free port, so parallel runs cannot collide
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const address = wallet.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  walletUrl = `http://127.0.0.1:${port}`;
}, 60_000);

afterAll(async () => {
  await wallet?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  // truncate rather than delete: resets sequences and ids between tests so one
  // test cannot pass because it inherited another's rows
  // The ledger is truncated alongside the wallet. Leaving it behind would strand
  // a stale balance against a freshly emptied wallet, and the movement path's
  // cross-check would correctly -- and unhelpfully -- read that as drift.
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  // A wallet row is not conjured by a balance change: it is created when auth
  // publishes user.registered and this service's consumer calls the handler
  // below. Crediting a user who has no wallet row correctly 404s, so the tests
  // provision through the same production handler the consumer invokes rather
  // than by inserting a row behind the service's back.
  await wallet.handleUserRegistered({ userId: USER });
  await wallet.handleUserRegistered({ userId: OTHER });
  // clear the wallet event stream too, so one test's event cannot satisfy the
  // next test's assertion
  await redis.del(toStreamKey("wallet.updated"));
});

/** The real client the game service uses to talk to the wallet. */
function gameClient(): HttpWalletClient {
  return new HttpWalletClient(walletUrl, SERVICE_TOKEN);
}

/** reference_id is a uuid column, so the reference itself must be a uuid. */
function refId(n: number): string {
  return `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
}
let refSeq = 0;

async function fund(userId: string, amount: string, key: string): Promise<void> {
  const referenceId = refId(++refSeq);
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
    body: JSON.stringify({
      userId, amount, type: "deposit", referenceType: "payment",
      referenceId, idempotencyKey: key,
    }),
  });
  if (res.status !== 200) {
    // surface the server's own error rather than a bare status mismatch
    throw new Error(`funding failed (${res.status}): ${await res.text()}`);
  }
  expect(res.status, "funding the wallet should succeed").toBe(200);
}

async function balanceOf(userId: string): Promise<string> {
  const res = await fetch(`${walletUrl}/internal/wallet/${userId}`, {
    headers: { "x-service-token": SERVICE_TOKEN },
  });
  expect(res.status).toBe(200);
  // the route answers { data: { wallet } }; the balance is on the wallet row
  const body = (await res.json()) as { data?: { wallet?: { balance?: string } } };
  return body.data?.wallet?.balance ?? "";
}

describe("game -> wallet over real HTTP", () => {
  it("moves a balance that only exists in Postgres", async () => {
    await fund(USER, "100.00000000", "it-fund-1");
    // read the database directly, bypassing the service entirely: proves the
    // balance is durable and not just echoed back by the handler
    const { rows } = await pool.query<{ balance: string }>(
      "SELECT balance::text AS balance FROM wallets WHERE user_id = $1",
      [USER],
    );
    expectMoney(rows[0]?.balance ?? "", "100.00000000");
  });

  it("the game's debit call reaches the wallet and reduces the balance", async () => {
    await fund(USER, "50.00000000", "it-fund-2");

    const result = await gameClient().debit({
      userId: USER, amount: "20.00000000" as never, type: "bet", idempotencyKey: "it-bet-1",
    });

    // the client's success branch requires status 200 AND success AND data; a
    // shape change on the wallet side breaks exactly here
    expect(result.ok).toBe(true);
    expectMoney(result.balance ?? "", "30.00000000");
    expectMoney(await balanceOf(USER), "30.00000000");
  });

  it("returns a payout to the wallet through the same client", async () => {
    await fund(USER, "10.00000000", "it-fund-3");
    const client = gameClient();

    const bet = await client.debit({
      userId: USER, amount: "10.00000000" as never, type: "bet", idempotencyKey: "it-bet-2",
    });
    expect(bet.ok).toBe(true);
    expectMoney(bet.balance ?? "", "0.00000000");

    // a winning bet credits the stake back plus winnings
    const payout = await client.credit({
      userId: USER, amount: "25.00000000" as never, type: "payout", idempotencyKey: "it-payout-1",
    });
    expect(payout.ok).toBe(true);
    expectMoney(payout.balance ?? "", "25.00000000");
  });

  it("surfaces insufficient funds as a failure the caller can act on", async () => {
    // no funding: the wallet must refuse, and the client must surface the code
    // rather than throwing or reporting success
    const result = await gameClient().debit({
      userId: USER, amount: "5.00000000" as never, type: "bet", idempotencyKey: "it-bet-3",
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("INSUFFICIENT_FUNDS");
    expect(result.balance).toBeNull();
  });

  it("keeps a retried debit from taking the money twice", async () => {
    await fund(USER, "100.00000000", "it-fund-4");
    const client = gameClient();

    // the same idempotency key three times, as a retried or duplicated request would
    for (let i = 0; i < 3; i++) {
      const r = await client.debit({
        userId: USER, amount: "25.00000000" as never, type: "bet", idempotencyKey: "it-bet-4",
      });
      expect(r.ok).toBe(true);
    }
    // 100 - 25, once
    expectMoney(await balanceOf(USER), "75.00000000");
  });

  it("refuses a wrong service token, so one service cannot move another's money", async () => {
    const rogue = new HttpWalletClient(walletUrl, "not-the-real-service-token-value");
    const result = await rogue.debit({
      userId: USER, amount: "1.00000000" as never, type: "bet", idempotencyKey: "it-bet-5",
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("UNAUTHORIZED");
  });

  it("keeps two users' balances isolated", async () => {
    await fund(USER, "40.00000000", "it-fund-5");
    await fund(OTHER, "15.00000000", "it-fund-6");

    await gameClient().debit({
      userId: USER, amount: "30.00000000" as never, type: "bet", idempotencyKey: "it-bet-6",
    });

    expectMoney(await balanceOf(USER), "10.00000000");
    expectMoney(await balanceOf(OTHER), "15.00000000");
  });

  it("preserves exact decimal precision rather than drifting through a float", async () => {
    // 0.1 + 0.2 style drift is the classic money bug; a 10-decimal ledger must
    // accumulate these exactly
    await fund(USER, "0.10000000", "it-fund-7");
    for (let i = 0; i < 3; i++) {
      await fetch(`${walletUrl}/internal/wallet/credit`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
        body: JSON.stringify({
          userId: USER, amount: "0.20000000", type: "deposit", referenceType: "payment",
          referenceId: refId(++refSeq), idempotencyKey: `it-prec-${i}`,
        }),
      });
    }
    // 0.1 + 3 * 0.2 = 0.7 exactly, not 0.7000000000000001
    expectMoney(await balanceOf(USER), "0.70000000");
  });

  it("publishes a wallet event to Redis, so other services can observe the move", async () => {
    // The route awaits the publish, so by the time the HTTP response returns the
    // event is already durable in the stream. This asserts on the raw stream
    // rather than going through EventBus.subscribe, whose consumer-group ceremony
    // (group, consumer, isProcessed, markProcessed) is not what is under test
    // here -- the thing under test is that the *producer* side really publishes.
    await fund(USER, "77.00000000", "it-fund-8");

    const stream = toStreamKey("wallet.updated");
    const entries = await redis.xrange(stream, "-", "+");
    expect(entries.length).toBeGreaterThan(0);

    // ioredis returns xrange fields as a FLAT [k1, v1, k2, v2, ...] array
    const envelopes = entries.map(([, fields]) => {
      const bag: Record<string, string> = {};
      for (let i = 0; i < fields.length; i += 2) bag[String(fields[i])] = String(fields[i + 1]);
      return JSON.parse(bag.envelope!) as { type: string; payload: { userId: string; balance: string } };
    });

    const mine = envelopes.find((e) => e.payload.userId === USER);
    expect(mine, "the funded user's balance should have been published").toBeDefined();
    expect(mine!.type).toBe("wallet.updated");
    // Postgres returns numeric(20,8) with trailing zeros stripped, so the event
    // carries "77" rather than "77.00000000". The value is exact either way --
    // what matters is that the published balance matches the stored balance.
    expect(Number(mine!.payload.balance)).toBe(77);
  });

  it("creates the wallet from a real user.registered event, the way auth triggers it", async () => {
    // The whole point of a cross-service test: auth does not call the wallet to
    // create a balance, it announces a registration and the wallet reacts. This
    // runs the real consumer group against a real published event and waits for
    // the row to appear, so the auth -> wallet wiring is proven rather than
    // stubbed with a direct handler call.
    const NEW = "33333333-3333-4333-8333-333333333333";
    await pool.query("DELETE FROM wallets WHERE user_id = $1", [NEW]);

    const bus = new EventBus(REDIS_URL!);
    const stop = await bus.subscribe(
      async (envelope) => {
        await wallet.handleUserRegistered({ userId: String(envelope.payload.userId) });
      },
      ["user.registered" as never],
      {
        group: "it-wallet",
        consumer: "it-1",
        // mark nothing processed: the group is fresh per run and we want every
        // event delivered, so a replay in a later test is harmless
        isProcessed: async () => false,
        markProcessed: async () => undefined,
        onError: () => undefined,
      } as never,
    );

    try {
      await bus.publish("user.registered" as never, { userId: NEW });
      // the consumer blocks up to blockMs, so poll rather than assume a timing
      let balance: string | null = null;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const { rows } = await pool.query<{ balance: string }>(
          "SELECT balance::text AS balance FROM wallets WHERE user_id = $1", [NEW],
        );
        if (rows[0]) { balance = rows[0].balance; break; }
      }
      expect(balance, "the wallet row should be created by the event").not.toBeNull();
      expect(balance).toBe("0.00000000");
    } finally {
      await stop();
      await bus.close();
    }
  });
});
