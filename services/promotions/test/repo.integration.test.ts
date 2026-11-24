import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { PgPromotionsRepository } from "../src/repo.js";

const connectionString = process.env.DATABASE_URL;

/** The cap is a database race, so it is only meaningful against real Postgres. */
describe.skipIf(!connectionString)("promotions repo (postgres integration)", () => {
  let pool: pg.Pool;
  let repo: PgPromotionsRepository;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: connectionString! });
    repo = new PgPromotionsRepository(pool);
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM promotions.promotion_claims");
    await pool.query("DELETE FROM promotions.promotions");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("never exceeds maxClaims when many users claim at once", async () => {
    const promotion = await repo.createPromotion({
      code: `CAP-${randomUUID()}`,
      type: "deposit_bonus",
      title: "Capped bonus",
      description: "",
      bonusAmount: "5.00000000",
      wageringRequirement: 1,
      maxClaims: 2,
      startsAt: "2020-01-01T00:00:00Z",
      expiresAt: "2030-01-01T00:00:00Z",
      active: true,
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        repo.createClaim({
          promotionId: promotion.id,
          userId: randomUUID(),
          claimedAt: new Date().toISOString(),
          bonusAmount: "5.00000000",
          wageringProgress: "0",
          wageringTarget: "5.00000000",
          // the pending row must exist before the wallet bonus leg
          status: "pending",
        }),
      ),
    );

    expect(results.filter((claim) => claim !== null)).toHaveLength(2);
    const stored = await repo.findById(promotion.id);
    expect(stored?.claimsCount).toBe(2);
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM promotions.promotion_claims WHERE promotion_id = $1",
      [promotion.id],
    );
    expect(rows[0]!.n).toBe("2");
  }, 15000);
});
