import { describe, it, expect } from "vitest";
import type { Pool } from "pg";

import { PgReferralRepository } from "../src/repo.js";

describe("PgReferralRepository SQL", () => {
  it("counts referred users once per tier, not their commission rows", async () => {
    // The HTTP tests use a fake repo that counts relations, so they could not
    // see that the real join counted one row per commission: three settled
    // bets from one referee reported referredCount: 3.
    let sql = "";
    const pool = {
      query: async (text: string) => {
        sql = text;
        return { rows: [] };
      },
    } as unknown as Pool;

    await new PgReferralRepository(pool).tierStatsFor("referrer-1");
    expect(sql).toMatch(/count\(DISTINCT r\.referred_id\)/);
  });

  it("re-reads only the locked referrer's uncredited rows", async () => {
    let sql = "";
    let values: unknown[] = [];
    const pool = {
      query: async (text: string, params?: unknown[]) => {
        sql = text;
        values = params ?? [];
        return { rows: [] };
      },
    } as unknown as Pool;

    await new PgReferralRepository(pool).listUncreditedForReferrer("referrer-2", 500);
    expect(sql).toMatch(/WHERE referrer_id = \$1 AND credited = false/);
    expect(values).toEqual(["referrer-2", 500]);
  });
});
