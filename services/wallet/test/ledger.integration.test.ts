import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DoubleEntryLedger } from "../src/ledger.js";

const connectionString = process.env.DATABASE_URL;

/**
 * The fake ledger test pins the SQL shape; this one proves Postgres actually
 * infers the partial unique index, since that inference is the whole fix.
 * Skipped when no database is configured, like the repo integration test.
 */
describe.skipIf(!connectionString)("double-entry ledger (postgres integration)", () => {
  let pool: pg.Pool;
  let ledger: DoubleEntryLedger;

  beforeAll(() => {
    const searchPath = connectionString!.includes("options=") ? "" : "?options=-csearch_path%3Dwallet";
    pool = new pg.Pool({ connectionString: connectionString! + searchPath });
    ledger = new DoubleEntryLedger(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("reuses one system account across journals and accumulates its balance", async () => {
    const userId = randomUUID();
    const refs = Array.from({ length: 4 }, () => randomUUID());
    const countSystem = () =>
      pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM ledger_accounts
          WHERE user_id IS NULL AND account_type = 'AFFILIATE_POOL' AND currency = 'COIN'`,
      );

    const before = Number((await countSystem()).rows[0]!.n);
    for (const ref of refs) {
      await ledger.postJournal(
        {
          referenceType: "P2_SYSTEM_ACCOUNT",
          referenceId: ref,
          lines: [
            { accountType: "USER_MAIN", userId, amount: "1" },
            { accountType: "AFFILIATE_POOL", amount: "-1" },
          ],
        },
        "COIN",
      );
    }

    const after = Number((await countSystem()).rows[0]!.n);
    expect(after).toBe(before + (before === 0 ? 1 : 0));

    const accounts = await pool.query<{ id: string; balance: string; n: string }>(
      `SELECT a.id, a.balance::text AS balance, count(l.id)::text AS n
         FROM ledger_accounts a
         LEFT JOIN journal_lines l ON l.account_id = a.id
        WHERE a.user_id IS NULL AND a.account_type = 'AFFILIATE_POOL' AND a.currency = 'COIN'
        GROUP BY a.id`,
    );
    // exactly one row carries all four lines, including on a DB that already
    // had a system account before the test
    const touched = accounts.rows.find((r) => Number(r.n) >= refs.length);
    expect(touched).toBeDefined();
    expect(Number(touched!.balance)).toBeLessThanOrEqual(-refs.length);
    expect(accounts.rows.filter((r) => Number(r.n) > 0)).toHaveLength(1);

    // cleanup only this test's data: the system account may be shared history
    await pool.query(
      `DELETE FROM journal_lines WHERE journal_entry_id IN (
         SELECT id FROM journal_entries WHERE reference_type = 'P2_SYSTEM_ACCOUNT' AND reference_id = ANY($1::text[])
       )`,
      [refs],
    );
    await pool.query(
      `DELETE FROM journal_entries WHERE reference_type = 'P2_SYSTEM_ACCOUNT' AND reference_id = ANY($1::text[])`,
      [refs],
    );
    await pool.query("DELETE FROM ledger_accounts WHERE user_id = $1", [userId]);
  });
});
