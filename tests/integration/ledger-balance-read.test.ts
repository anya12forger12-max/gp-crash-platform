import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";

/**
 * A balance must be readable through the ledger, after a movement that went through the
 * wallet row.
 *
 * This file exists because of a defect that every other money test was structurally
 * incapable of seeing. `wallets.balance` is a denormalised column and it is correct, so
 * asserting on it proves the write path and nothing else. The system also reads balances
 * from the double-entry ledger, and that read filtered on a **hardcoded currency** while
 * the ledger accounts are created with the **wallet row's** currency -- `wallets.currency`
 * defaulted to `'INR'` against a reader that assumed `'COIN'`. The two never matched, so:
 *
 *   wallet_transactions                  1 row
 *   wallets.balance                      250.00000000
 *   ledger_accounts  USER_MAIN  INR      250.00000000
 *   GET /internal/wallet/balances/:id    0
 *
 * A deposit landed, was journalled, and the wallet's own balance endpoint reported the
 * player had nothing -- with no error anywhere. The bonus route escaped by accident: it
 * posted its journal with an explicit `'COIN'` default, so that path was internally
 * consistent while every deposit was not.
 *
 * So: the assertions below read the balance **through the ledger route**, after a movement
 * made through the wallet row. That is the path production uses and the path nothing
 * exercised.
 */
const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const REDIS_URL = process.env.IT_REDIS_URL;

if (!BASE_IT_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const DATABASE_URL = `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dwallet`;
const pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
const SECRET = "local-internal-service-token-0123456789";
const PLAYER = randomUUID();

let redis: Redis;
let wallet: WalletService;
let walletUrl: string;

beforeAll(async () => {
  const { rows } = await pool.query<{ s: string }>("SELECT current_schema() AS s");
  if (rows[0]?.s !== "wallet") throw new Error(`expected the wallet schema, connected to ${rows[0]?.s}`);

  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: 3000, DATABASE_URL, REDIS_URL, SERVICE_TOKEN: SECRET, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(pool),
    redis,
    ledger: new DoubleEntryLedger(pool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const addr = wallet.server.address();
  walletUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
}, 60_000);

afterAll(async () => {
  await wallet?.close().catch(() => undefined);
  redis?.disconnect();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await wallet.handleUserRegistered({ userId: PLAYER });
});

/** The balance as the system reports it to a caller: through the ledger. */
async function ledgerBalance(): Promise<Decimal> {
  const res = await fetch(`${walletUrl}/internal/wallet/balances/${PLAYER}`, {
    headers: { "x-service-token": SECRET },
  });
  const body = await res.text();
  const json = JSON.parse(body) as { data?: { balance?: string; currency?: string } };
  if (json.data?.balance === undefined) throw new Error(`no balance in ${body}`);
  return new Decimal(json.data.balance);
}

async function credit(amount: string, key: string): Promise<void> {
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SECRET },
    body: JSON.stringify({
      userId: PLAYER,
      amount,
      type: "deposit",
      referenceType: "payment",
      idempotencyKey: key,
    }),
  });
  if (!res.ok) throw new Error(`credit refused ${res.status}: ${await res.text()}`);
}

describe("a balance is readable through the ledger after a wallet-row movement", () => {
  it("reports the credited amount, which is what a deposited balance looked like as zero", async () => {
    await credit("250.00000000", `deposit-${randomUUID()}`);
    // the denormalised column, for contrast: it was always right, which is exactly why the
    // suite never noticed that the ledger read was not
    const { rows } = await pool.query<{ balance: string }>(
      "SELECT balance::text AS balance FROM wallets WHERE user_id = $1",
      [PLAYER],
    );
    expect(rows[0]?.balance).toBe("250.00000000");
    // and the ledger read, which is what the balances endpoint uses
    expect((await ledgerBalance()).toFixed(8)).toBe("250.00000000");
  });

  it("reports the account currency it actually read, not a literal", async () => {
    await credit("10.00000000", `deposit-${randomUUID()}`);
    const res = await fetch(`${walletUrl}/internal/wallet/balances/${PLAYER}`, {
      headers: { "x-service-token": SECRET },
    });
    const json = (await res.json()) as { data?: { currency?: string } };
    const { rows } = await pool.query<{ currency: string }>(
      "SELECT currency FROM wallets WHERE user_id = $1",
      [PLAYER],
    );
    expect(json.data?.currency).toBe(rows[0]?.currency);
  });

  it("keeps reporting the balance after a debit", async () => {
    await credit("300.00000000", `deposit-${randomUUID()}`);
    const debit = await fetch(`${walletUrl}/internal/wallet/debit`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": SECRET },
      body: JSON.stringify({
        userId: PLAYER, amount: "100.00000000", type: "bet",
        // required by walletDebitSchema: an enum, not a free string
        referenceType: "bet",
        idempotencyKey: `bet-${randomUUID()}`,
      }),
    });
    expect(debit.status).toBe(200);
    expect((await ledgerBalance()).toFixed(8)).toBe("200.00000000");
  });

  it("serialises two concurrent movements that share an idempotency key", async () => {
    /**
     * The replay probe used to run *before* the wallet row was locked. Two concurrent
     * movements with the same key therefore both read "nothing here yet", then serialised
     * on the row lock and both inserted -- and the second collided with the unique index on
     * `wallet_transactions.idempotency_key`, surfacing as an internal error.
     *
     * So a client that fired the same request twice -- a retry, a double tap, two replicas
     * racing -- was told its money had moved when it had not. The unique index was the only
     * thing stopping that being a double spend: with the index gone, both inserts succeed.
     *
     * Asserted on both halves: both callers get an answer (not one an error), and the money
     * moves once.
     */
    await credit("1000.00000000", `deposit-${randomUUID()}`);

    /**
     * Repeated, because a race that reproduces roughly one time in four cannot prove
     * anything from a single attempt -- the first version of this test passed with the
     * defect restored, which is exactly the trap: a test that cannot fail is not evidence.
     *
     * Each round uses its own idempotency key and asserts both halves independently, so a
     * collision anywhere in the loop fails the test rather than being averaged away.
     */
    const ROUNDS = 12;
    for (let round = 1; round <= ROUNDS; round++) {
      const key = `withdraw-${round}-${randomUUID()}`;

      const debit = () =>
        fetch(`${walletUrl}/internal/wallet/debit`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-service-token": SECRET },
          body: JSON.stringify({
            userId: PLAYER, amount: "10.00000000", type: "withdrawal",
            referenceType: "bet", idempotencyKey: key,
          }),
        });

      const [first, second] = await Promise.all([debit(), debit()]);
      for (const [label, res] of [["first", first], ["second", second]] as const) {
        const body = await res.text();
        expect(res.status, `round ${round} ${label}: ${body}`).toBe(200);
        expect(JSON.parse(body).success, `round ${round} ${label}: ${body}`).toBe(true);
      }

      // the money moved once for this key
      const { rows } = await pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM wallet_transactions WHERE idempotency_key = $1",
        [key],
      );
      expect(Number(rows[0]?.n), `round ${round}: key applied more than once`).toBe(1);
    }

    // and the running total agrees: 1000 less ten per round, once each
    expect((await ledgerBalance()).toFixed(8)).toBe((1000 - 10 * ROUNDS).toFixed(8));
  });

  it("holds every account of a player in one denomination", async () => {
    /**
     * The invariant that makes the read reliable: a single-currency read is only safe while
     * a player has accounts in one denomination.
     *
     * This is the split that caused the defect in the first place -- the wallet row said
     * INR while the bonus route wrote COIN -- and it is why both write paths now derive the
     * currency rather than assuming one.
     */
    await credit("50.00000000", `deposit-${randomUUID()}`);
    await fetch(`${walletUrl}/internal/wallet/credit-bonus`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": SECRET },
      body: JSON.stringify({ userId: PLAYER, amount: "5.00000000", reason: "test reward", rewardId: randomUUID() }),
    });
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(DISTINCT currency)::text AS n FROM ledger_accounts WHERE user_id = $1",
      [PLAYER],
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });
}, 60_000);