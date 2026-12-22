import { createRequire } from "node:module";
import { describe, it, expect } from "vitest";

const require = createRequire(import.meta.url);
const migration = require("../migrations/006_currency_coin.cjs") as {
  up: (pgm: { sql: (statement: string) => Promise<unknown> }) => Promise<void>;
};

describe("006_currency_coin", () => {
  it("merges duplicate accounts before renaming their currency", async () => {
    const statements: string[] = [];
    await migration.up({ sql: async (statement) => { statements.push(statement); } });

    const merge = statements.findIndex((s) => s.includes("FOR dup IN"));
    const rename = statements.findIndex((s) => s.includes("UPDATE wallet.ledger_accounts SET currency = 'COIN'"));

    expect(merge).toBeGreaterThanOrEqual(0);
    expect(rename).toBeGreaterThan(merge);
    // Repoint journal history and remove the duplicate before the unique index
    // sees two rows claiming the same (user, account type, COIN) tuple.
    const flat = statements[merge]!.replace(/\s+/g, " ");
    expect(flat).toContain("UPDATE wallet.journal_lines SET account_id = dup.coin_id");
    expect(flat).toContain("DELETE FROM wallet.ledger_accounts WHERE id = dup.legacy_id");
  });
});
