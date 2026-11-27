import { describe, it, expect, beforeEach, afterEach } from "vitest";
import pg from "pg";
import Decimal from "decimal.js";
import { PgWalletRepository } from "../src/repo.js";
import { DoubleEntryLedger } from "../src/ledger.js";

const connectionString = process.env.DATABASE_URL;

describe.skipIf(!connectionString)("wallet-repo (postgres integration)", () => {
  let pool: pg.Pool;
  let repo: PgWalletRepository;
  let ledger: DoubleEntryLedger;
  let userId: string;
  let key: (name: string) => string;
  let movementKeys: string[];
  let userIds: string[];

  beforeEach(async () => {
    const searchPath = connectionString!.includes("options=") ? "" : "?options=-csearch_path%3Dwallet";
    pool = new pg.Pool({ connectionString: connectionString! + searchPath });
    repo = new PgWalletRepository(pool);
    ledger = new DoubleEntryLedger(pool);
    userId = crypto.randomUUID();
    userIds = [userId];
    movementKeys = [];
    // Idempotency keys must be unique per run — the dev DB persists transactions.
    key = (name: string) => `${userId}${name}`;
  });

  afterEach(async () => {
    if (pool) {
      // Movements are written by the ledger; clean its journal first, then the
      // wallet read model. Cascades remove this run's transactions.
      await pool.query(
        `DELETE FROM journal_lines WHERE journal_entry_id IN (
           SELECT id FROM journal_entries
            WHERE reference_type = 'MOVEMENT' AND reference_id = ANY($1::text[])
         )`,
        [movementKeys],
      ).catch(() => undefined);
      await pool.query(
        `DELETE FROM journal_entries
          WHERE reference_type = 'MOVEMENT' AND reference_id = ANY($1::text[])`,
        [movementKeys],
      ).catch(() => undefined);
      await pool.query("DELETE FROM ledger_accounts WHERE user_id = ANY($1::uuid[])", [userIds]).catch(() => undefined);
      await pool.query("DELETE FROM wallets WHERE user_id = ANY($1::uuid[])", [userIds]).catch(() => undefined);
      await pool.end();
    }
  });

  const move = async (
    input: { userId: string; type: "deposit" | "bet" | "payout"; amount: string; idempotencyKey: string },
    signed: string,
  ) => {
    movementKeys.push(input.idempotencyKey);
    return ledger.postMovement(
      {
        userId: input.userId,
        amount: input.amount,
        type: input.type,
        referenceType: input.type === "deposit" ? "payment" : "bet",
        referenceId: null,
        idempotencyKey: input.idempotencyKey,
      },
      new Decimal(signed),
    );
  };

  it("reads movements written by the ledger and replays an idempotent key", async () => {
    const wallet = await repo.createWallet(userId);
    expect(wallet.userId).toBe(userId);

    const credit = await move(
      { userId, amount: "100.50000000", type: "deposit", idempotencyKey: key("dep") },
      "+100.50000000",
    );
    expect(credit.ok).toBe(true);
    if (credit.ok) expect(credit.balance).toBe("100.50000000");

    const stored = await repo.getTransactionByIdempotencyKey(key("dep"));
    expect(stored).toMatchObject({ type: "deposit", amount: "100.5", balanceAfter: "100.5" });
    expect(await repo.findEntryByKey(key("dep"))).toEqual(stored);

    const replay = await move(
      { userId, amount: "100.50000000", type: "deposit", idempotencyKey: key("dep") },
      "+100.50000000",
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.created).toBe(false);
      // canonical, unpadded money string -- the stored NUMERIC is 8dp
      expect(replay.balance).toBe("100.5");
    }

    const debit = await move(
      { userId, amount: "30.25000000", type: "bet", idempotencyKey: key("bet1") },
      "-30.25000000",
    );
    expect(debit.ok).toBe(true);
    expect((await repo.findWalletByUser(userId))?.balance).toBe("70.25");

    const txs = await repo.listTransactions(userId, { limit: 10 });
    expect(txs.items.map((t) => t.type)).toEqual(["bet", "deposit"]);
  }, 15000);

  it("pages transactions sharing one millisecond exactly once (composite cursor)", async () => {
    const wallet = await repo.createWallet(userId);
    const stamp = "2026-01-01T00:00:00.000Z";
    for (let i = 0; i < 6; i++) {
      await pool.query(
        `INSERT INTO wallet_transactions
           (id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key, created_at)
         VALUES (gen_random_uuid(), $1, 'deposit', 1, $2, 'payment', NULL, $3, $4)`,
        [wallet.id, i + 1, key(`same-ms-${i}`), stamp],
      );
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result = await repo.listTransactions(userId, { cursor: cursor ?? undefined, limit: 2 });
      seen.push(...result.items.map((item) => item.id));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);

    // A bare id from an older client still works: its timestamp is resolved
    // from the row before applying the composite comparison.
    const first = await repo.listTransactions(userId, { limit: 2 });
    const legacy = await repo.listTransactions(userId, { cursor: first.items[1]!.id, limit: 2 });
    const ordered = await pool.query<{ id: string }>(
      `SELECT id FROM wallet_transactions WHERE wallet_id = $1 ORDER BY created_at DESC, id DESC`,
      [wallet.id],
    );
    expect(legacy.items.map((item) => item.id)).toEqual(ordered.rows.slice(2, 4).map((r) => r.id));
  }, 15000);

  it("returns NO_WALLET when moving a user without a wallet", async () => {
    const absent = crypto.randomUUID();
    const res = await move(
      { userId: absent, amount: "5", type: "bet", idempotencyKey: key("absent") },
      "-5",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NO_WALLET");
  }, 15000);

  it("returns INSUFFICIENT_FUNDS without writing a transaction", async () => {
    await repo.createWallet(userId);
    const res = await move(
      { userId, amount: "1000", type: "bet", idempotencyKey: key("overdraw") },
      "-1000",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("INSUFFICIENT_FUNDS");
    expect(await repo.listTransactions(userId, { limit: 10 })).toMatchObject({ items: [] });
  }, 15000);

  it("IDEMPOTENCY_CONFLICT when a key is replayed for a different user", async () => {
    const userA = userId;
    const userB = crypto.randomUUID();
    userIds.push(userB);
    await repo.createWallet(userA);
    await repo.createWallet(userB);
    const original = await move(
      { userId: userA, amount: "10", type: "deposit", idempotencyKey: key("shared") },
      "+10",
    );
    expect(original.ok).toBe(true);
    const cross = await move(
      { userId: userB, amount: "10", type: "deposit", idempotencyKey: key("shared") },
      "+10",
    );
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.code).toBe("IDEMPOTENCY_CONFLICT");

    // the second user's wallet and transaction list are untouched
    expect((await repo.findWalletByUser(userB))?.balance).toBe("0");
    expect(await repo.listTransactions(userB, { limit: 10 })).toMatchObject({ items: [] });
  }, 15000);

  it("IDEMPOTENCY_CONFLICT when one key is replayed with a different amount", async () => {
    await repo.createWallet(userId);
    const first = await move(
      { userId, amount: "10", type: "deposit", idempotencyKey: key("amount") },
      "+10",
    );
    expect(first.ok).toBe(true);
    const different = await move(
      { userId, amount: "20", type: "deposit", idempotencyKey: key("amount") },
      "+20",
    );
    expect(different.ok).toBe(false);
    if (!different.ok) expect(different.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await repo.findWalletByUser(userId))?.balance).toBe("10");
  }, 15000);

  it("serialises the global key lock when two users race with one idempotency key", async () => {
    const userB = crypto.randomUUID();
    userIds.push(userB);
    await repo.createWallet(userId);
    await repo.createWallet(userB);
    const shared = key("race");
    const results = await Promise.allSettled([
      move({ userId, amount: "5", type: "deposit", idempotencyKey: shared }, "+5"),
      move({ userId: userB, amount: "5", type: "deposit", idempotencyKey: shared }, "+5"),
    ]);
    const outcomes = results.map((r) => (r.status === "fulfilled" ? r.value : { ok: false, code: "THREW" }));
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(outcomes.some((r) => !r.ok && r.code === "IDEMPOTENCY_CONFLICT")).toBe(true);

    const balances = [await repo.findWalletByUser(userId), await repo.findWalletByUser(userB)].map((w) => w?.balance);
    expect(balances.filter((b) => b === "5")).toHaveLength(1);
    expect(balances.filter((b) => b === "0")).toHaveLength(1);
  }, 15000);
});
