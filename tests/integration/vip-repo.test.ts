import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgVipRepository, VipRowMissingError } from "../../services/vip/src/repo.js";

/**
 * The VIP loyalty service, against a real database.
 *
 * VIP is where wagering volume turns into tier, and tier turns into rakeback. The
 * counters are the mechanism, so the properties worth proving are the ones a Map
 * cannot express: that increments accumulate rather than overwrite when they
 * arrive together, that a claim cannot be taken twice, and that the seeded tier
 * ladder is actually the ladder the code selects from.
 *
 * A player can easily have several bets settling at once, so concurrent
 * `addWagered` is the normal case rather than an exotic one. Losing volume there
 * does not throw -- it silently slows a player's progression and lowers the rakeback
 * they are entitled to, which is the kind of defect that is invisible until a
 * player complains months later.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const DATABASE_URL = BASE_IT_URL ? `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3Dvip` : "";

if (!DATABASE_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

let pool: Pool;
let repo: PgVipRepository;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  repo = new PgVipRepository(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM rakeback_claims");
  await pool.query("DELETE FROM vip_progress");
});

describe("vip loyalty, executed by Postgres", () => {
  it("seeds an ordered tier ladder, since selection reads it", async () => {
    const tiers = await repo.listTiers();
    expect(tiers.length).toBeGreaterThan(1);
    // strictly increasing level, and thresholds that do not go backwards: a ladder
    // that doubled back would make tier selection depend on row order
    for (let i = 1; i < tiers.length; i++) {
      expect(Number(tiers[i]!.level)).toBeGreaterThan(Number(tiers[i - 1]!.level));
      expect(Number(tiers[i]!.minWager)).toBeGreaterThan(Number(tiers[i - 1]!.minWager));
    }
  });

  it("accumulates concurrent wagers instead of losing volume", async () => {
    const userId = randomUUID();
    const tiers = await repo.listTiers();
    await repo.ensureProgress(userId, tiers[0]!.id);

    // 20 concurrent settlements, as happens whenever a player has several bets in
    // flight. The increments are done by the database (`total_wagered = total_wagered
    // + $2`), so nothing is lost; this pins that, because the obvious refactor to
    // read-then-write would pass every sequential test and quietly lose money.
    await Promise.all(
      Array.from({ length: 20 }, () => repo.addWagered(userId, "10.00000000")),
    );

    const { rows } = await pool.query<{ total: string }>(
      "SELECT total_wagered::text AS total FROM vip_progress WHERE user_id = $1", [userId],
    );
    expect(rows[0]!.total).toBe("200.00000000");
  });

  it("returns the exact 8-decimal representation, not a float", async () => {
    /**
     * Money as a float is the defect this whole codebase avoids everywhere else.
     * 0.1 + 0.2 in binary floating point is 0.30000000000000004, and a VIP counter
     * that drifts is a counter that disagrees with the wallet.
     */
    const userId = randomUUID();
    const tiers = await repo.listTiers();
    await repo.ensureProgress(userId, tiers[0]!.id);
    const row = await repo.addWagered(userId, "0.10000000");
    await repo.addWagered(userId, "0.20000000");
    expect(row.totalWagered).toBe("0.10000000");
    const after = await repo.getProgress(userId);
    expect(after!.totalWagered).toBe("0.30000000");
  });

  it("will not let the same rakeback claim be taken twice", async () => {
    /**
     * The idempotency key is the only thing standing between a retried request and
     * a double-spend of the player's rakeback, so it needs the database to arbitrate
     * rather than a check-then-insert.
     */
    const userId = randomUUID();
    const key = `rakeback-${randomUUID()}`;
    const first = await repo.createClaim({ userId, amount: "25.00000000", loyaltyCoins: "0.00000000", walletIdempotencyKey: key });
    expect(first).not.toBeNull();

    // a retry of the identical request is a no-op, not a second payout
    const retry = await repo.createClaim({ userId, amount: "25.00000000", loyaltyCoins: "0.00000000", walletIdempotencyKey: key });
    expect(retry).toBeNull();

    const { rows } = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM rakeback_claims WHERE user_id = $1", [userId]);
    expect(rows[0]!.n).toBe("1");
  });

  it("keeps concurrent claims under the same key to exactly one payout", async () => {
    const userId = randomUUID();
    const key = `rakeback-race-${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        repo.createClaim({ userId, amount: "25.00000000", loyaltyCoins: "0.00000000", walletIdempotencyKey: key }),
      ),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const { rows } = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM rakeback_claims");
    expect(rows[0]!.n).toBe("1");
  });

  it("records a tier change once, and treats a repeat as a no-op", async () => {
    const userId = randomUUID();
    const tiers = await repo.listTiers();
    const base = await repo.ensureProgress(userId, tiers[0]!.id);
    expect(base.tierId).toBe(tiers[0]!.id);

    // accrual is the only writer of total_wagered; tier sync reads what it left
    await repo.addWagered(userId, tiers[1]!.minWager);
    const upgraded = await repo.applyTierChange({ userId, tiers });
    expect(upgraded?.fromTierId).toBe(tiers[0]!.id);
    expect(upgraded?.toTierId).toBe(tiers[1]!.id);

    // replaying the same transition must not duplicate history
    const again = await repo.applyTierChange({ userId, tiers });
    expect(again).toBeNull();

    const { rows } = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM vip_tier_history WHERE user_id = $1", [userId]);
    expect(rows[0]!.n).toBe("1");
  });

  it("takes the tier from the locked row and never rewrites total_wagered", async () => {
    /**
     * The caller used to compute the target from a progress row read before the
     * lock, then pass that row's total_wagered back. Wagers that accrued in
     * between were erased -- a player could lose tier progress and money
     * reporting with no error. The repository now owns both decisions.
     */
    const userId = randomUUID();
    const tiers = await repo.listTiers();
    await repo.ensureProgress(userId, tiers[0]!.id);
    await repo.addWagered(userId, tiers[1]!.minWager);
    const before = (await repo.getProgress(userId))!;

    const change = await repo.applyTierChange({ userId, tiers });
    expect(change?.toTierId).toBe(tiers[1]!.id);
    expect(change?.totalWagered).toBe(before.totalWagered);
    expect((await repo.getProgress(userId))!.totalWagered).toBe(before.totalWagered);
  });

  it("names the operation that actually failed", async () => {
    /**
     * Every one of these five methods reported the *previous* method's name, so a
     * missing progress row raised "addRakeback failed" when the caller was
     * `addWagered`. A misdirected error in a money path costs the on-call engineer
     * the one thing they need: which call to look at. This asserts the name, so the
     * labels cannot drift apart again unnoticed.
     */
    const missing = randomUUID();
    await expect(repo.addWagered(missing, "1.00000000")).rejects.toThrow(/addWagered/);
    await expect(repo.addRakeback(missing, "1.00000000")).rejects.toThrow(/addRakeback/);
    await expect(repo.addLoyaltyCoins(missing, "1.00000000")).rejects.toThrow(/addLoyaltyCoins/);
    await expect(repo.subtractRakebackAccrued(missing, "1.00000000")).rejects.toThrow(/subtractRakebackAccrued/);
    // and it is a typed error carrying the user, not a generic failure
    await expect(repo.addWagered(missing, "1.00000000")).rejects.toBeInstanceOf(VipRowMissingError);
  });
});