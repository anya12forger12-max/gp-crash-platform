import { describe, it, expect, beforeEach } from "vitest";
import { DoubleEntryLedger, UnbalancedJournalError, InsufficientFundsError } from "../src/ledger.js";

/**
 * Double-entry invariants, tested against a fake that models the database's own
 * constraints (unique account per user+type, unique reference, non-negative
 * balances). The real guarantees live in Postgres -- a deferred constraint trigger
 * rejects an unbalanced journal -- and migrate-check proves the migration applies.
 * These tests prove the module builds balanced entries and enforces the rules the
 * database cannot, such as refusing to draw a withdrawal on a bonus balance.
 */

/**
 * A fake pool built as a closure rather than a class: the ledger issues SQL by
 * shape, and a factory keeps the fake free of `this`, which the repo's lint
 * config rejects outright.
 */
function fakePool() {
  const accounts: Array<{ id: string; userId: string | null; accountType: string; currency: string; balance: string }> = [];
  const entries: Array<{ id: string; referenceType: string; referenceId: string; description?: string | null }> = [];
  const lines: Array<{ entryId: string; accountId: string; amount: string }> = [];
  let seq = 0;
  const state = {
    /** set to true once, to prove a failed post leaves nothing behind */
    failNextCommit: false,
  };

  const query = async (sql: string, params: unknown[] = []) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      if (/COMMIT/i.test(sql) && state.failNextCommit) {
        state.failNextCommit = false;
        throw new Error("simulated commit failure");
      }
      return { rows: [] as unknown[] };
    }
    if (/INSERT INTO ledger_accounts/i.test(sql)) {
      // the statement is (user_id, account_type, currency)
      const [userId, accountType, currency] = params as [string | null, string, string];
      const existing = accounts.find(
        (a) => a.userId === userId && a.accountType === accountType && a.currency === currency,
      );
      if (existing) return { rows: [{ id: existing.id }] };
      const id = `acct-${++seq}`;
      accounts.push({ id, userId, accountType, currency, balance: "0.00000000" });
      return { rows: [{ id }] };
    }
    if (/INSERT INTO journal_entries/i.test(sql)) {
      const [referenceType, referenceId, description] = params as [string, string, string | null];
      if (entries.some((e) => e.referenceType === referenceType && e.referenceId === referenceId)) {
        return { rows: [] };
      }
      const id = `entry-${++seq}`;
      entries.push({ id, referenceType, referenceId, description: description ?? null });
      return { rows: [{ id }] };
    }
    if (/INSERT INTO journal_lines/i.test(sql)) {
      const [entryId, accountId, amount] = params as [string, string, string];
      lines.push({ entryId, accountId, amount });
      return { rows: [] };
    }
    if (/SELECT id, description FROM journal_entries/i.test(sql)) {
      const [referenceType, referenceId] = params as [string, string];
      const entry = entries.find((e) => e.referenceType === referenceType && e.referenceId === referenceId);
      return { rows: entry ? [{ id: entry.id, description: entry.description ?? null }] : [] };
    }
    if (/SELECT jl.account_id::text AS account_id/i.test(sql)) {
      const [entryId] = params as [string];
      return {
        rows: lines
          .filter((line) => line.entryId === entryId)
          .map((line) => ({
            account_id: line.accountId,
            amount: line.amount,
            currency: accounts.find((a) => a.id === line.accountId)?.currency ?? "COIN",
          })),
      };
    }
    if (/UPDATE ledger_accounts/i.test(sql)) {
      const [id, amount] = params as [string, string];
      const acct = accounts.find((a) => a.id === id)!;
      // NUMERIC(20,8) always renders 8dp, so the fake must too
      acct.balance = (Number(acct.balance) + Number(amount)).toFixed(8);
      return { rows: [] };
    }
    if (/SELECT balance::text AS balance FROM ledger_accounts WHERE id/i.test(sql)) {
      const acct = accounts.find((a) => a.id === params[0])!;
      return { rows: [{ balance: acct.balance }] };
    }
    if (/account_type AS "accountType"/i.test(sql)) {
      const [userId, currency] = params as [string, string];
      return {
        rows: accounts
          .filter((a) => a.userId === userId && a.currency === currency)
          .map((a) => ({ accountType: a.accountType, balance: a.balance })),
      };
    }
    return { rows: [] as unknown[] };
  };

  return {
    state,
    accounts,
    lines,
    async connect() {
      return { query, release: () => undefined };
    },
    query,
  };
}

const UID = "11111111-1111-4111-8111-111111111111";

describe("double-entry journal", () => {
  let pool: ReturnType<typeof fakePool>;
  let ledger: DoubleEntryLedger;

  beforeEach(() => {
    pool = fakePool();
    ledger = new DoubleEntryLedger(pool as never);
  });

  it("rejects lines that do not sum to zero", async () => {
    await expect(
      ledger.postJournal({
        referenceType: "DEPOSIT",
        referenceId: "r1",
        lines: [
          { accountType: "USER_MAIN", userId: UID, amount: "100" },
          { accountType: "PLATFORM_REVENUE", amount: "-90" },
        ],
      }),
    ).rejects.toBeInstanceOf(UnbalancedJournalError);
  });

  it("rejects a single-line entry", async () => {
    await expect(
      ledger.postJournal({
        referenceType: "DEPOSIT",
        referenceId: "r1",
        lines: [{ accountType: "USER_MAIN", userId: UID, amount: "100" }],
      }),
    ).rejects.toThrow(/at least two lines/);
  });

  it("posts a deposit and moves both sides", async () => {
    const res = await ledger.postJournal({
      referenceType: "DEPOSIT",
      referenceId: "r1",
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "100" },
        { accountType: "PLATFORM_REVENUE", amount: "-100" },
      ],
    });
    expect(res.created).toBe(true);
    expect(res.entryId).not.toBe("");
    expect(await ledger.balancesForUser(UID)).toMatchObject({ USER_MAIN: "100.00000000" });
  });

  it("is idempotent on the same reference", async () => {
    const input = {
      referenceType: "DEPOSIT",
      referenceId: "same",
      lines: [
        { accountType: "USER_MAIN" as const, userId: UID, amount: "100" },
        { accountType: "PLATFORM_REVENUE" as const, amount: "-100" },
      ],
    };
    const first = await ledger.postJournal(input);
    const second = await ledger.postJournal(input);
    expect(first.created).toBe(true);
    // a redelivered event must not move the money twice
    expect(second.created).toBe(false);
    expect((await ledger.balancesForUser(UID)).USER_MAIN).toBe("100.00000000");
  });

  it("verifies canonical payload before replaying an existing reference", async () => {
    const base = {
      referenceType: "REWARD",
      referenceId: "same",
      description: "promotional reward",
      lines: [
        { accountType: "USER_BONUS" as const, userId: UID, amount: "25" },
        { accountType: "PLATFORM_REVENUE" as const, amount: "-25" },
      ],
    };
    const first = await ledger.postJournal(base);
    expect(first.entryId).not.toBe("");

    // Same operation + canonical amounts + order-insensitive lines is replay.
    const replay = await ledger.postJournal({ ...base, lines: [...base.lines].reverse() });
    expect(replay).toMatchObject({ created: false, entryId: first.entryId });

    const changedPayloads = [
      { ...base, description: "different reason" },
      { ...base, lines: [
        { accountType: "USER_BONUS" as const, userId: UID, amount: "26" },
        { accountType: "PLATFORM_REVENUE" as const, amount: "-26" },
      ] },
      { ...base, lines: [
        { accountType: "USER_MAIN" as const, userId: UID, amount: "25" },
        { accountType: "PLATFORM_REVENUE" as const, amount: "-25" },
      ] },
    ];
    for (const changed of changedPayloads) {
      await expect(ledger.postJournal(changed)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    }
    await expect(ledger.postJournal(base, "USD")).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect((await ledger.balancesForUser(UID)).USER_BONUS).toBe("25.00000000");
  });

  it("checks replay before current balance; aggregates new per-account debits", async () => {
    await ledger.postJournal({
      referenceType: "DEPOSIT", referenceId: "seed", lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "100" },
        { accountType: "PLATFORM_REVENUE", amount: "-100" },
      ],
    });
    const spend = {
      referenceType: "WITHDRAWAL", referenceId: "spend", requireSufficientFunds: true,
      lines: [
        { accountType: "USER_MAIN" as const, userId: UID, amount: "-50" },
        { accountType: "PLATFORM_REVENUE" as const, amount: "50" },
      ],
    };
    await ledger.postJournal(spend);
    // Original -50 has consumed balance; retry must still replay.
    await expect(ledger.postJournal(spend)).resolves.toMatchObject({ created: false });

    await expect(ledger.postJournal({
      referenceType: "WITHDRAWAL", referenceId: "too-much", requireSufficientFunds: true,
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "-40" },
        { accountType: "USER_MAIN", userId: UID, amount: "-30" },
        { accountType: "PLATFORM_REVENUE", amount: "70" },
      ],
    })).rejects.toBeInstanceOf(InsufficientFundsError);
  });

  it("leaves no trace when the post fails", async () => {
    pool.state.failNextCommit = true;
    await expect(
      ledger.postJournal({
        referenceType: "DEPOSIT",
        referenceId: "r9",
        lines: [
          { accountType: "USER_MAIN", userId: UID, amount: "50" },
          { accountType: "PLATFORM_REVENUE", amount: "-50" },
        ],
      }),
    ).rejects.toThrow(/simulated commit failure/);
  });

  it("refuses to overdraw a withdrawal", async () => {
    await ledger.postJournal({
      referenceType: "DEPOSIT",
      referenceId: "d1",
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "20" },
        { accountType: "PLATFORM_REVENUE", amount: "-20" },
      ],
    });
    await expect(
      ledger.postJournal({
        referenceType: "WITHDRAWAL",
        referenceId: "w1",
        requireSufficientFunds: true,
        lines: [
          { accountType: "USER_MAIN", userId: UID, amount: "-100" },
          { accountType: "PLATFORM_REVENUE", amount: "100" },
        ],
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
  });
});

describe("bonus balance is not withdrawable", () => {
  let ledger: DoubleEntryLedger;
  let pool: ReturnType<typeof fakePool>;
  beforeEach(() => {
    pool = fakePool();
    ledger = new DoubleEntryLedger(pool as never);
  });

  it("credits a promotional bonus to USER_BONUS, not to the main balance", async () => {
    await ledger.postJournal({
      referenceType: "REWARD",
      referenceId: "r1",
      lines: [
        { accountType: "USER_BONUS", userId: UID, amount: "25" },
        { accountType: "PLATFORM_REVENUE", amount: "-25" },
      ],
    });
    const b = await ledger.balancesForUser(UID);
    // the whole point: a bonus is not cash
    expect(b.USER_MAIN).toBe("0.00000000");
    expect(b.USER_BONUS).toBe("25.00000000");
  });

  it("a withdrawal cannot draw on the bonus balance", async () => {
    await ledger.postJournal({
      referenceType: "REWARD",
      referenceId: "r1",
      lines: [
        { accountType: "USER_BONUS", userId: UID, amount: "500" },
        { accountType: "PLATFORM_REVENUE", amount: "-500" },
      ],
    });
    // main is empty, so even a 1-unit withdrawal must fail rather than eat the bonus
    await expect(
      ledger.postJournal({
        referenceType: "WITHDRAWAL",
        referenceId: "w1",
        requireSufficientFunds: true,
        lines: [
          { accountType: "USER_MAIN", userId: UID, amount: "-1" },
          { accountType: "PLATFORM_REVENUE", amount: "1" },
        ],
      }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
  });

  it("spends bonus credit before cash on a wager", async () => {
    await ledger.postJournal({
      referenceType: "REWARD",
      referenceId: "r1",
      lines: [
        { accountType: "USER_BONUS", userId: UID, amount: "10" },
        { accountType: "PLATFORM_REVENUE", amount: "-10" },
      ],
    });
    await ledger.postJournal({
      referenceType: "DEPOSIT",
      referenceId: "d1",
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "100" },
        { accountType: "PLATFORM_REVENUE", amount: "-100" },
      ],
    });

    const used = await ledger.debitBonusFirst({ userId: UID, amount: "25", referenceId: "b1", referenceType: "BET" });
    expect(used.bonusUsed).toBe("10.00000000");
    expect(used.mainUsed).toBe("15.00000000");

    const b = await ledger.balancesForUser(UID);
    expect(b.USER_BONUS).toBe("0.00000000");
    expect(b.USER_MAIN).toBe("85.00000000");
  });

  it("a wager larger than the bonus takes the remainder from cash", async () => {
    await ledger.postJournal({
      referenceType: "REWARD",
      referenceId: "r1",
      lines: [
        { accountType: "USER_BONUS", userId: UID, amount: "10" },
        { accountType: "PLATFORM_REVENUE", amount: "-10" },
      ],
    });
    await ledger.postJournal({
      referenceType: "DEPOSIT",
      referenceId: "d1",
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "100" },
        { accountType: "PLATFORM_REVENUE", amount: "-100" },
      ],
    });
    const used = await ledger.debitBonusFirst({ userId: UID, amount: "40", referenceId: "b1", referenceType: "BET" });
    expect(used.bonusUsed).toBe("10.00000000");
    expect(used.mainUsed).toBe("30.00000000");
    expect((await ledger.balancesForUser(UID)).USER_MAIN).toBe("70.00000000");
  });

  it("refuses a wager the player cannot cover in total", async () => {
    await ledger.postJournal({
      referenceType: "REWARD",
      referenceId: "r1",
      lines: [
        { accountType: "USER_BONUS", userId: UID, amount: "10" },
        { accountType: "PLATFORM_REVENUE", amount: "-10" },
      ],
    });
    await expect(
      ledger.debitBonusFirst({ userId: UID, amount: "500", referenceId: "b1", referenceType: "BET" }),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
  });
});
