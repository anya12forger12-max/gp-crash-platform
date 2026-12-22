import { describe, it, expect } from "vitest";
import type { Pool } from "pg";

import { PgResponsibleGamingRepository } from "../src/repo.js";

describe("PgResponsibleGamingRepository SQL", () => {
  it("nets wagering credits against debits and excludes withdrawals", async () => {
    // Wallet amounts are signed (negative = debit). Summing only negative
    // amounts treated a payout as no loss and a withdrawal as another loss,
    // so a winning player could be blocked by their own 100 payout.
    let sql = "";
    const pool = {
      query: async (text: string) => {
        sql = text;
        return { rows: [] };
      },
    } as unknown as Pool;

    await new PgResponsibleGamingRepository(pool).netLossSince("user-1", new Date(0).toISOString());
    expect(sql).toMatch(/SUM\(-t\.amount\)/);
    expect(sql).not.toMatch(/'withdrawal'/);
  });
});
