import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

import { PgVipRepository } from "../src/repo.js";
import type { TierChange } from "../src/repo.js";

function historyRow(over: Partial<TierChange> = {}): TierChange {
  return {
    userId: "user-1",
    fromTierId: 1,
    toTierId: 2,
    totalWagered: "100.00000000",
    changedAt: new Date(0).toISOString(),
    ...over,
  };
}

describe("PgVipRepository.applyTierChange", () => {
  it("never writes stale totals; history uses total_wagered read under FOR UPDATE", async () => {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes('SELECT tier_id AS "tierId"')) {
          return { rows: [{ tierId: 1, totalWagered: "100.00000000" }] };
        }
        if (sql.includes("INSERT INTO vip_tier_history")) return { rows: [historyRow()] };
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: async () => client } as unknown as Pool;
    const repo = new PgVipRepository(pool);

    await repo.applyTierChange({ userId: "user-1", toTierId: 2 });

    const select = calls.find((call) => call.sql.includes('SELECT tier_id AS "tierId"'))!;
    expect(select.sql).toContain("total_wagered::text");
    expect(select.sql).toContain("FOR UPDATE");

    const update = calls.find((call) => call.sql.trimStart().startsWith("UPDATE vip_progress"))!;
    expect(update.sql).toContain("SET tier_id = $2");
    expect(update.sql).not.toMatch(/total_wagered\s*=/);
    expect(update.values).toEqual(["user-1", 2]);

    const insert = calls.find((call) => call.sql.includes("INSERT INTO vip_tier_history"))!;
    expect(insert.values).toEqual(["user-1", 1, 2, "100.00000000"]);
    expect(client.release).toHaveBeenCalled();
  });
});
