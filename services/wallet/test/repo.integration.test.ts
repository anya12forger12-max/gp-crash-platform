import { describe, it, expect, beforeEach, afterEach } from "vitest";
import pg from "pg";
import { PgWalletRepository } from "../src/repo.js";

const connectionString = process.env.DATABASE_URL;

describe.skipIf(!connectionString)("wallet-repo (postgres integration)", () => {
  let pool: pg.Pool;
  let repo: PgWalletRepository;
  let userId: string;
  let key: (name: string) => string;

  beforeEach(async () => {
    const searchPath = connectionString!.includes("options=") ? "" : "?options=-csearch_path%3Dwallet";
    pool = new pg.Pool({ connectionString: connectionString! + searchPath });
    repo = new PgWalletRepository(pool);
    userId = crypto.randomUUID();
    // Idempotency keys must be unique per run — the dev DB persists transactions.
    key = (name: string) => `${userId}${name}`;
  });

  afterEach(async () => {
    if (pool) {
      // Cascade deletes transactions for this run's wallet, keeping the dev DB tidy.
      await pool.query("DELETE FROM wallets WHERE user_id = $1", [userId]).catch(() => undefined);
      await pool.end();
    }
  });

  it("creates a wallet, applies movements, and replays idempotent keys", async () => {
    const wallet = await repo.createWallet(userId);
    expect(wallet.userId).toBe(userId);

    const credit = await repo.applyMovement(
      { userId, amount: "100.50000000", type: "deposit", referenceType: "payment", referenceId: null, idempotencyKey: key("dep") },
      "+100.50000000",
    );
    expect(credit.ok).toBe(true);
    if (credit.ok) expect(credit.wallet.balance).toBe("100.5");

    const replay = await repo.applyMovement(
      { userId, amount: "100.50000000", type: "deposit", referenceType: "payment", referenceId: null, idempotencyKey: key("dep") },
      "+100.50000000",
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.wallet.balance).toBe("100.5");

    const debit = await repo.applyMovement(
      { userId, amount: "30.25000000", type: "bet", referenceType: "bet", referenceId: null, idempotencyKey: key("bet1") },
      "-30.25000000",
    );
    expect(debit.ok).toBe(true);
    if (debit.ok) expect(debit.wallet.balance).toBe("70.25");

    const insufficient = await repo.applyMovement(
      { userId, amount: "1000.00", type: "bet", referenceType: "bet", referenceId: null, idempotencyKey: key("bet2") },
      "-1000.00",
    );
    expect(insufficient.ok).toBe(false);
    if (!insufficient.ok) expect(insufficient.code).toBe("INSUFFICIENT_FUNDS");

    const txs = await repo.listTransactions(userId, { limit: 10 });
    expect(txs.items.length).toBe(2);
    expect(txs.items[0]!.type).toBe("bet");
  }, 15000);

  it("paginates a compound (created_at,id) cursor without gaps when timestamps tie", async () => {
    const wallet = await repo.createWallet(userId);
    const ids = [
      "99999999-9999-4999-8999-999999999999",
      "11111111-1111-4111-8111-111111111111",
      "77777777-7777-4777-8777-777777777777",
      "22222222-2222-4222-8222-222222222222",
      "88888888-8888-4888-8888-888888888888",
    ];
    const shared = "2026-01-01T00:00:00Z";
    for (const id of ids) {
      await pool.query(
        `INSERT INTO wallet_transactions
           (id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key, created_at)
         VALUES ($1,$2,'deposit','1','1','payment',NULL,$3,$4::timestamptz)`,
        [id, wallet.id, key(id), shared],
      );
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const res = await repo.listTransactions(userId, { limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...res.items.map((tx) => tx.id));
      cursor = res.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(seen).toEqual([...ids].sort().reverse());
  }, 15000);

  it("NO_WALLET when moving a user without a wallet", async () => {
    const absent = crypto.randomUUID();
    const res = await repo.applyMovement(
      { userId: absent, amount: "5", type: "bet", referenceType: "bet", referenceId: null, idempotencyKey: key("absent") },
      "-5",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NO_WALLET");
  }, 15000);

  it("IDEMPOTENCY_CONFLICT when a key is replayed for a different user", async () => {
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    await repo.createWallet(userA);
    await repo.createWallet(userB);
    const original = await repo.applyMovement(
      { userId: userA, amount: "10", type: "deposit", referenceType: "payment", referenceId: null, idempotencyKey: key("shared") },
      "+10",
    );
    expect(original.ok).toBe(true);
    const cross = await repo.applyMovement(
      { userId: userB, amount: "10", type: "deposit", referenceType: "payment", referenceId: null, idempotencyKey: key("shared") },
      "+10",
    );
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.code).toBe("IDEMPOTENCY_CONFLICT");
  }, 15000);
});