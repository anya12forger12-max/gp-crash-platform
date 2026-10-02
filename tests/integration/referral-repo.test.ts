import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgReferralRepository } from "../../services/referral/src/repo.js";

/**
 * The referral service, against a real database.
 *
 * Referral is the one place in the platform where a user can generate money for
 * another user, so its invariants are financial invariants: a player is referred
 * once and by one person, a bet pays commission once, and nobody earns commission
 * on their own betting.
 *
 * Two of those three were already in the schema as UNIQUE constraints, which is
 * the right place for them -- the database arbitrates a redelivered `bet.settled`
 * event, and no amount of concurrent application logic can pay twice. The third
 * was enforced only in an HTTP handler, which turned out not to be enough.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dreferral` : "";

if (!DATABASE_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

let pool: Pool;
let repo: PgReferralRepository;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  repo = new PgReferralRepository(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM referral_commissions");
  await pool.query("DELETE FROM referral_relations");
  await pool.query("DELETE FROM referral_codes");
});

const relation = (referrerId: string, referredId: string) => ({
  referrerId, referredId, tierLevel: 1, commissionPercent: "5.00",
});

describe("referral, executed by Postgres", () => {
  it("gives a user one stable code, and it is unique across users", async () => {
    const a = randomUUID();
    const b = randomUUID();
    const first = await repo.getOrCreateCode(a);
    const again = await repo.getOrCreateCode(a);
    expect(again.code).toBe(first.code);

    const other = await repo.getOrCreateCode(b);
    expect(other.code).not.toBe(first.code);
    expect(await repo.findUserByCode(first.code)).toBe(a);
    expect(await repo.findUserByCode("NOPE0000")).toBeNull();
  });

  it("refuses to let anyone be their own referrer", async () => {
    /**
     * The defect this file found. Self-referral was rejected in the signup HTTP
     * handler -- and only there. `insertRelations` is the method that actually
     * writes the rows, and it will happily write `referrer_id = referred_id`.
     *
     * That matters more than it looks, because `referred_id` is UNIQUE. A
     * self-referential row is therefore *permanent*: the user is recorded as
     * already-referred, so every legitimate attempt to be referred by a real
     * person afterwards silently conflicts and is skipped. One bad row costs that
     * player their referrer's commission for good, and the money that never arrives
     * has no error attached to it.
     */
    const me = randomUUID();
    await expect(repo.insertRelations([relation(me, me)])).rejects.toThrow(/referrer_relations_self_referral_check|check/i);
  });

  it("lets a player be referred only once", async () => {
    const alice = randomUUID();
    const bob = randomUUID();
    const carol = randomUUID();

    const first = await repo.insertRelations([relation(alice, bob)]);
    expect(first).toHaveLength(1);

    // a second referrer for the same player is ignored rather than remapping them
    const second = await repo.insertRelations([relation(carol, bob)]);
    expect(second).toHaveLength(0);

    const referrers = await repo.listReferrersOf(bob);
    expect(referrers).toHaveLength(1);
    expect(referrers[0]!.referrerId).toBe(alice);
  });

  it("keeps a batch insert from remapping a player already referred", async () => {
    /**
     * The mapping job is a batch, so one event carrying several relations can
     * contain the same referred user twice under different referrers. The unique
     * constraint has to collapse that without taking the whole batch down.
     */
    const alice = randomUUID();
    const bob = randomUUID();
    const carol = randomUUID();
    const out = await repo.insertRelations([
      relation(alice, bob),
      relation(carol, bob),
      relation(alice, carol),
    ]);
    expect(out).toHaveLength(2);
    expect((await repo.listRelationsFor(alice)).length).toBe(2);
  });

  it("never pays commission twice for the same bet, even concurrently", async () => {
    const referrer = randomUUID();
    const referred = randomUUID();
    const betId = randomUUID();
    const roundId = randomUUID();
    await repo.insertRelations([relation(referrer, referred)]);

    // a redelivered bet.settled is normal, not exceptional: the event bus
    // guarantees at-least-once, so the same bet can arrive more than once
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        repo.insertCommission({
          referrerId: referrer, referredId: referred, betId, roundId,
          tierLevel: 1, amount: "12.50000000",
        }),
      ),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM referral_commissions WHERE bet_id = $1", [betId],
    );
    expect(rows[0]!.n).toBe("1");
  });

  it("keeps the amount exact and separates credited from pending", async () => {
    const referrer = randomUUID();
    const referred = randomUUID();
    await repo.insertRelations([relation(referrer, referred)]);
    await repo.insertCommission({
      referrerId: referrer, referredId: referred,
      betId: randomUUID(), roundId: randomUUID(),
      tierLevel: 2, amount: "0.30000000",
    });

    // uncredited work is what the payout job drains, so it must be exactly the rows
    // that have not been paid
    const pending = await repo.listUncredited(10);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.amount).toBe("0.30000000");
    expect(pending[0]!.credited).toBe(false);

    await pool.query("UPDATE referral_commissions SET credited = true");
    expect(await repo.listUncredited(10)).toHaveLength(0);
  });

  it("summarises tier stats from the commissions actually recorded", async () => {
    const referrer = randomUUID();
    const referred = randomUUID();
    await repo.insertRelations([relation(referrer, referred)]);
    await repo.insertCommission({
      referrerId: referrer, referredId: referred,
      betId: randomUUID(), roundId: randomUUID(), tierLevel: 3, amount: "10.00000000",
    });

    const stats = await repo.tierStatsFor(referrer);
    const tier3 = stats.find((s) => s.tierLevel === 1);
    expect(tier3?.count).toBe(1);
    expect(tier3?.earned).toBe("10.00000000");
    expect(tier3?.commissionPercent).toBe("5.00");
  });
});