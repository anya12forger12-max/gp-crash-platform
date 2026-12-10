import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { toDecimal } from "@gp/shared-types";

import { DoubleEntryLedger, type MovementInput } from "../src/ledger.js";

const INPUT: MovementInput = {
  userId: "user-1",
  amount: "5",
  type: "payout",
  referenceType: "vip",
  referenceId: "claim-1",
  idempotencyKey: "claim-1",
};

function replayedPool(over: Partial<{
  user_id: string;
  amount: string;
  type: string;
  reference_type: string | null;
  reference_id: string | null;
}> = {}) {
  const calls: string[] = [];
  const client = {
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      if (sql.includes("FROM wallets WHERE user_id")) {
        return { rows: [{ id: "wallet-1", balance: "100.00000000", currency: "COIN" }] };
      }
      if (sql.includes("FROM wallet_transactions t JOIN wallets w")) {
        return {
          rows: [
            {
              id: "original-entry",
              balance_after: "105.00000000",
              user_id: over.user_id ?? INPUT.userId,
              amount: over.amount ?? "5.00000000",
              type: over.type ?? INPUT.type,
              reference_type: over.reference_type === undefined ? INPUT.referenceType : over.reference_type,
              reference_id: over.reference_id === undefined ? INPUT.referenceId : over.reference_id,
            },
          ],
        };
      }
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  return { pool: { connect: async () => client } as unknown as Pool, calls, client };
}

describe("postMovement idempotency replay vs conflict", () => {
  it("replays only an identical operation and returns the original result", async () => {
    const { pool, calls } = replayedPool();
    const result = await new DoubleEntryLedger(pool).postMovement(INPUT, toDecimal("5"));

    expect(result).toEqual({ ok: true, created: false, balance: "105.00000000", entryId: "original-entry" });
    expect(calls.some((sql) => sql.includes("INSERT INTO ledger_accounts"))).toBe(false);
    expect(calls.some((sql) => sql.includes("INSERT INTO journal_entries"))).toBe(false);
    expect(calls.some((sql) => sql.includes("INSERT INTO wallet_transactions"))).toBe(false);
  });

  it("rejects same key + changed amount, type, reference, or user", async () => {
    const changes: Array<Parameters<typeof replayedPool>[0]> = [
      { amount: "6.00000000" },
      { type: "adjustment" },
      { reference_type: "admin" },
      { reference_id: "claim-2" },
      { reference_id: null },
    ];
    for (const over of changes) {
      const { pool } = replayedPool(over);
      const result = await new DoubleEntryLedger(pool).postMovement(INPUT, toDecimal("5"));
      expect(result).toMatchObject({ ok: false, created: false, code: "IDEMPOTENCY_CONFLICT" });
    }
  });

  it("rejects retry where caller asks for changed amount under an existing key", async () => {
    const { pool } = replayedPool({ amount: "5.00000000" });
    const result = await new DoubleEntryLedger(pool).postMovement(INPUT, toDecimal("6"));
    expect(result).toMatchObject({ ok: false, created: false, code: "IDEMPOTENCY_CONFLICT" });
  });

  it("rejects key reuse by another user without returning their balance", async () => {
    const { pool } = replayedPool({ user_id: "other-user" });
    const result = await new DoubleEntryLedger(pool).postMovement(INPUT, toDecimal("5"));
    expect(result).toMatchObject({ ok: false, created: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(JSON.stringify(result)).not.toContain("105");
  });
});
