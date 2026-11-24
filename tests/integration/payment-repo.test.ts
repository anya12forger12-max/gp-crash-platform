import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgPaymentRepository } from "../../services/payment/src/repo.js";
import { deriveDepositAddress } from "../../services/payment/src/payment.js";

/**
 * The payment service's SQL, against a real database.
 *
 * Deposits and withdrawals move the most consequential money in the platform, and
 * this repository had never been executed by Postgres. Every repository that has
 * been migrated since -- tournaments, history, game -- turned out to have a
 * defect that no in-memory fake could see, including one that only appears under
 * concurrency.
 *
 * The centrepiece is the deposit-address derivation. A crypto deposit works by
 * giving the player a fresh address and crediting whatever arrives to it, so the
 * *uniqueness* of that address is the entire mechanism. It is derived from
 * (seed, userId, coin, network, index), and the index is obtained by counting the
 * addresses the player already has. Count-then-insert is a race unless the
 * database arbitrates it, and there is no unique constraint on
 * (user_id, coin, network, derivation_index) to do so.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dpayment` : "";
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const pool = new Pool({ connectionString: DATABASE_URL, max: 10 });
const repo = new PgPaymentRepository(pool);

const PLAYER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const OTHER = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";
const SEED = "a".repeat(64);

beforeAll(async () => {
  // prove the schema is really in use, rather than discovering it as a confusing
  // "relation does not exist" from a test assertion
  const { rows } = await pool.query<{ s: string }>("SELECT current_schema() AS s");
  if (rows[0]?.s !== "payment") throw new Error(`expected the payment schema, connected to ${rows[0]?.s}`);
});

afterAll(async () => {
  await pool.end().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE payments, crypto_addresses, webhook_events RESTART IDENTITY CASCADE");
});

/** The address-issuing sequence, exactly as the deposit route performs it. */
async function issueAddress(userId: string, coin = "USDT", network = "TRC20"): Promise<string> {
  const { address } = await repo.allocateAddress({ userId, coin, network }, (index) =>
    deriveDepositAddress(userId, coin, network, index, SEED),
  );
  return address;
}

describe("the payment repository, executed by Postgres", () => {
  it("records a deposit and reads it back with its status", async () => {
    const payment = await repo.create({
      userId: PLAYER,
      direction: "deposit",
      method: "crypto",
      currency: "USDT",
      amount: "100.00000000",
      status: "pending",
      provider: "crypto",
      cryptoAddress: "TSomeAddress",
      destination: { note: "first deposit" },
      idempotencyKey: "pay-key-0001",
    });
    expect(payment.status).toBe("pending");
    expect(Number(payment.amount)).toBe(100);
    // jsonb round-trips as an object rather than as text
    expect(payment.destination).toMatchObject({ note: "first deposit" });

    const read = await repo.findById(payment.id);
    expect(read?.id).toBe(payment.id);
  });

  it("returns the original payment for a replayed idempotency key without minting a second row", async () => {
    const input = {
      userId: PLAYER, direction: "deposit" as const, method: "crypto" as const, currency: "USDT",
      amount: "100.00000000", status: "pending" as const, provider: "crypto",
      idempotencyKey: "pay-key-0002",
    };
    const first = await repo.create(input);
    // The unique index is the concurrency boundary. ON CONFLICT DO NOTHING + a
    // read-back makes a replay indistinguishable from a sequential retry: both
    // callers see the same committed row instead of the loser getting a 500.
    const replay = await repo.create(input);
    expect(replay.id).toBe(first.id);
    expect(replay.amount).toBe(first.amount);
    const { rows } = await pool.query<{ n: number; amount: string }>(
      "SELECT count(*)::int AS n, min(amount::text) AS amount FROM payments WHERE idempotency_key = $1", [input.idempotencyKey],
    );
    expect(rows[0]?.n).toBe(1);
    expect(rows[0]?.amount).toBe("100.00000000");
  });

  it("keeps players' deposit addresses separate", async () => {
    const mine = await issueAddress(PLAYER);
    const theirs = await issueAddress(OTHER);
    expect(mine).not.toBe(theirs);
    expect(await repo.countAddressForUser(PLAYER, "USDT", "TRC20")).toBe(1);
    expect(await repo.countAddressForUser(OTHER, "USDT", "TRC20")).toBe(1);
  });

  it("issues a fresh address per deposit, so funds cannot be mixed up", async () => {
    const first = await issueAddress(PLAYER);
    const second = await issueAddress(PLAYER);
    expect(first).not.toBe(second);
    expect(await repo.countAddressForUser(PLAYER, "USDT", "TRC20")).toBe(2);
  });

  it("never issues one deposit address twice under concurrent deposits", async () => {
    /**
     * The mechanism by which a crypto deposit is credited.
     *
     * If two concurrent deposits are handed the same derivation index, the
     * derivation is deterministic, so they are handed the *same address* -- and
     * every coin sent to it is then indistinguishable between the two payments.
     * One player's deposit could be matched to another's payment record, and
     * neither could be reconciled afterwards.
     *
     * The index comes from a count, and count-then-insert is a race unless the
     * database arbitrates it.
     */
    const CONCURRENT = 10;
    const addresses = await Promise.all(
      Array.from({ length: CONCURRENT }, () => issueAddress(PLAYER)),
    );

    expect(
      new Set(addresses).size,
      `distinct addresses were ${new Set(addresses).size} of ${CONCURRENT}: ${addresses.join(" ")}`,
    ).toBe(CONCURRENT);

    // and the indices behind them are distinct too, since the address is derived
    // from the index
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(DISTINCT derivation_index)::int AS n FROM crypto_addresses WHERE user_id = $1",
      [PLAYER],
    );
    expect(rows[0]?.n).toBe(CONCURRENT);
  });

  it("does not hand two coins an address on one derivation index", async () => {
    // the same race across networks, which the count-based index also cannot
    // distinguish because it filters on coin and network
    const [trc, btc] = await Promise.all([issueAddress(PLAYER, "USDT", "TRC20"), issueAddress(PLAYER, "BTC", "BTC")]);
    expect(trc).not.toBe(btc);
  });

  it("advances a payment through its statuses", async () => {
    const payment = await repo.create({
      userId: PLAYER, direction: "deposit", method: "crypto", currency: "USDT",
      amount: "100.00000000", status: "pending", provider: "crypto", idempotencyKey: "status-key-1",
    });
    const confirmed = await repo.setStatus(payment.id, "confirmed", { txHash: "0xabc", confirmations: 3 });
    expect(confirmed?.status).toBe("confirmed");
    expect(confirmed?.txHash).toBe("0xabc");
    expect(confirmed?.confirmations).toBe(3);

    const completed = await repo.setStatus(payment.id, "completed");
    expect(completed?.status).toBe("completed");
  });

  it("records who reviewed a withdrawal, so an approval is attributable", async () => {
    const admin = "cccccccc-3333-4333-8333-cccccccc3333";
    const withdrawal = await repo.create({
      userId: PLAYER, direction: "withdrawal", method: "fiat", currency: "INR",
      amount: "500.00000000", status: "awaiting_approval", provider: "bank",
      idempotencyKey: "review-key-0001",
    });
    await repo.setReviewedBy(withdrawal.id, admin);
    const after = await repo.findById(withdrawal.id);
    expect(after?.reviewedBy).toBe(admin);
  });

  it("keeps an unprocessed webhook replayable, then refuses redelivery once processed", async () => {
    const input = {
      provider: "crypto",
      eventId: "evt-0001",
      payload: { txHash: "0xdef", amount: "100" },
    };
    // A replay before the credit succeeds must re-open the same row rather than be
    // deduped away -- otherwise a wallet blip loses the deposit forever.
    expect(await repo.recordWebhook(input)).toBe(true);
    expect(await repo.recordWebhook(input)).toBe(true);
    const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM webhook_events");
    expect(rows[0]?.n).toBe(1);

    await repo.markWebhookProcessed(input.eventId);
    // Once the money has moved, an old callback is a no-op.
    expect(await repo.recordWebhook(input)).toBe(false);
  });

  it("finds a payment by its transaction hash, which is how a deposit is matched", async () => {
    const hash = `0x${randomUUID().replace(/-/g, "")}`;
    await repo.create({
      userId: PLAYER, direction: "deposit", method: "crypto", currency: "USDT",
      amount: "0", status: "pending", provider: "crypto", idempotencyKey: "hash-key-0001",
    });
    await repo.setStatus(
      (await repo.listByUser(PLAYER, 10, 0))[0]!.id,
      "confirmed",
      { txHash: hash },
    );
    const found = await repo.findByTxHash(hash);
    expect(found?.userId).toBe(PLAYER);
  });

  it("lists a player's payments newest first and not other players'", async () => {
    for (const [i, key] of ["list-key-1", "list-key-2"].entries()) {
      await repo.create({
        userId: PLAYER, direction: "deposit", method: "crypto", currency: "USDT",
        amount: String(10 * (i + 1)), status: "pending", provider: "crypto", idempotencyKey: key,
      });
    }
    await repo.create({
      userId: OTHER, direction: "deposit", method: "crypto", currency: "USDT",
      amount: "999.00000000", status: "pending", provider: "crypto", idempotencyKey: "list-key-other",
    });
    const mine = await repo.listByUser(PLAYER, 10, 0);
    expect(mine).toHaveLength(2);
    expect(mine.every((p) => p.userId === PLAYER)).toBe(true);
    expect(Number(mine[0]?.amount)).toBe(20);
  });

  it("holds money exactly, with no float drift across many amounts", async () => {
    // numeric(20,8) is the money contract; summing in float would lose the
    // pennies that this platform is required to keep
    let expected = 0;
    for (const amount of ["0.10000000", "0.20000000", "0.30000000"]) {
      await repo.create({
        userId: PLAYER, direction: "deposit", method: "fiat", currency: "INR",
        amount, status: "pending", provider: "bank", idempotencyKey: `drift-${amount}`,
      });
      expected += Number(amount);
    }
    const { rows } = await pool.query<{ total: string }>(
      "SELECT sum(amount)::text AS total FROM payments WHERE user_id = $1", [PLAYER],
    );
    // 0.1 + 0.2 + 0.3 is 0.60000001 in a float and 0.60000000 in money
    expect(rows[0]?.total).toBe("0.60000000");
    expect(Number(rows[0]?.total)).toBeCloseTo(expected, 8);
  });
});