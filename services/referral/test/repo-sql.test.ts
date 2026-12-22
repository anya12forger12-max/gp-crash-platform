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

  it("persists the exact payout rows/key/amount before the wallet call", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const pool = {
      query: async (text: string, params?: unknown[]) => {
        calls.push({ sql: text, values: params ?? [] });
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new PgReferralRepository(pool);
    const ids = ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"];

    expect(await repo.createAttempt({
      referrerId: "referrer-1",
      idempotencyKey: "referral-batch:key",
      commissionIds: ids,
      amount: "12.50000000",
    })).toBeNull();
    expect(calls[0]!.sql).toMatch(/INSERT INTO referral_credit_attempts/);
    expect(calls[0]!.sql).toMatch(/ON CONFLICT DO NOTHING/);
    expect(calls[0]!.values).toEqual([
      "referrer-1", "referral-batch:key", JSON.stringify(ids), "12.50000000",
    ]);

    await repo.getPendingAttempt("referrer-1");
    expect(calls[1]!.sql).toMatch(/WHERE referrer_id = \$1 AND status = 'pending'/);

    await repo.markAttemptSettled("attempt-1");
    expect(calls[2]!.sql).toMatch(/status = 'settled'/);
  });
});
