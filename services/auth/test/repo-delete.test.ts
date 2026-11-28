import { createRequire } from "node:module";
import type { Pool, QueryResult } from "pg";
import { describe, expect, it } from "vitest";
import { PgAuthRepository } from "../src/repo.js";

const require = createRequire(import.meta.url);
const migration = require("../migrations/003_anonymisable_username.cjs") as {
  up: (pgm: { alterColumn: (table: string, column: string, opts: Record<string, unknown>) => void }) => void;
};

/** A pool that mirrors the checked-in schema instead of silently accepting anything. */
function schemaEnforcingPool(usernameNullable: boolean) {
  const calls: string[] = [];
  const pool = {
    query: async (sql: string): Promise<QueryResult> => {
      calls.push(sql);
      if (/auth_(sessions|devices|password_resets)/.test(sql)) {
        throw new Error(`relation ${sql.match(/auth_[a-z_]+/)?.[0]} does not exist`);
      }
      if (!usernameNullable && /UPDATE users/.test(sql) && /username = NULL/.test(sql)) {
        throw new Error("null value in column username violates not-null constraint");
      }
      return { rows: [], rowCount: 1, command: "DELETE", oid: 0, fields: [] } as QueryResult;
    },
  } as unknown as Pool;
  return { pool, calls };
}

const USER_ID = "11111111-1111-4111-8111-111111111111";

describe("account closure", () => {
  it("deletes from the tables the auth migrations actually create", async () => {
    const { pool, calls } = schemaEnforcingPool(true);
    await new PgAuthRepository(pool).deleteUser(USER_ID);
    expect(calls).toHaveLength(4);
    expect(calls[0]).toContain("DELETE FROM sessions");
    expect(calls[1]).toContain("DELETE FROM devices");
    expect(calls[2]).toContain("DELETE FROM password_resets");
    expect(calls[3]).toContain("username = NULL");
  });

  it("requires migration 003 before username can be anonymised", async () => {
    const { pool } = schemaEnforcingPool(false);
    await expect(new PgAuthRepository(pool).deleteUser(USER_ID)).rejects.toThrow(/not-null/);

    const alterations: Array<{ table: string; column: string; opts: Record<string, unknown> }> = [];
    migration.up({ alterColumn: (table, column, opts) => { alterations.push({ table, column, opts }); } });
    expect(alterations).toEqual([{ table: "users", column: "username", opts: { notNull: false } }]);
  });
});
