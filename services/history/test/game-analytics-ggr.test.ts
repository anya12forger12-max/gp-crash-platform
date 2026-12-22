import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PgHistoryRepository } from "../src/repo.js";

/**
 * GGR is a money value resolved to 1e-8, so it must be computed with Decimal.
 *
 * Float subtraction of two near-equal totals loses the difference to
 * catastrophic cancellation: the adversarial pair below differs by exactly
 * 32e-8, but `(Number(w) - Number(p)).toFixed(8)` renders "0.00000031".
 * This test drives the REAL repository against a pool returning Postgres
 * NUMERIC-as-text -- the fake cannot prove the real arithmetic, which is
 * exactly how this class of defect hides behind a green suite.
 */
describe("gameAnalytics GGR uses Decimal arithmetic", () => {
  const WAGERED = "37026565.55223963";
  const PAYOUT = "37026565.55223931";

  function repoReturning(row: Record<string, string | number | null>): PgHistoryRepository {
    const pool = {
      query: async () => ({ rows: [row], rowCount: 1 }),
      // biome-ignore lint/suspicious/noExplicitAny: minimal pool stand-in
    } as unknown as Pool;
    return new PgHistoryRepository(pool);
  }

  function analyticsRow(overrides: Partial<Record<string, string | number | null>> = {}) {
    return {
      bets: 4,
      settled: 3,
      totalWagered: WAGERED,
      totalPayout: PAYOUT,
      bestMultiplier: "4.00000000",
      avgBet: "9256641.38805991",
      avgPayout: "12342188.51744310",
      ...overrides,
    };
  }

  it("resolves near-equal totals to the exact 1e-8 difference", async () => {
    const repo = repoReturning(analyticsRow());
    const a = await repo.gameAnalytics(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-02T00:00:00Z"));
    // exact: 37026565.55223963 - 37026565.55223931 = 0.00000032
    expect(a.ggr).toBe("0.00000032");
    expect(a.totalWagered).toBe(WAGERED);
    expect(a.totalPayout).toBe(PAYOUT);
  });

  it("keeps GGR exact when the house lost money (negative GGR)", async () => {
    const repo = repoReturning(analyticsRow({ totalWagered: "10.00000001", totalPayout: "20.00000002" }));
    const a = await repo.gameAnalytics(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-02T00:00:00Z"));
    expect(a.ggr).toBe("-10.00000001");
  });

  it("reports zero, not NaN, for an empty window", async () => {
    const repo = repoReturning(analyticsRow({
      bets: 0,
      settled: 0,
      totalWagered: "0",
      totalPayout: "0",
      avgBet: "0",
      avgPayout: "0",
      bestMultiplier: null,
    }));
    const a = await repo.gameAnalytics(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-02T00:00:00Z"));
    expect(a.ggr).toBe("0.00000000");
    expect(a.rtpPercent).toBe("0.0000");
    expect(a.winRate).toBe("0.0000");
  });
});
