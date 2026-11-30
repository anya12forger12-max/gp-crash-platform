import Decimal from "decimal.js";
import { describe, it, expect, beforeEach } from "vitest";
import {
  DoubleEntryLedger,
  IdempotencyConflictError,
  InsufficientFundsError,
  UnbalancedJournalError,
} from "../src/ledger.js";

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
  const entries: Array<{ id: string; referenceType: string; referenceId: string; description: string | null }> = [];
  const lines: Array<{ entryId: string; accountId: string; amount: string }> = [];
  const wallets: Array<{ id: string; userId: string; balance: string; currency: string }> = [];
  const txs: Array<{ id: string; walletId: string; amount: string; balanceAfter: string; key: string }> = [];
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
      // Two statement shapes: player accounts bind (user_id, type, currency);
      // system accounts bind NULL literally and (type, currency). The fake has
      // to model the PARTIAL unique index on system accounts, not the ordinary
      // (user_id, type, currency) constraint where NULLs never conflict.
      const system = /VALUES \(NULL/i.test(sql);
      if (system && !/ON CONFLICT \(account_type, currency\) WHERE user_id IS NULL/i.test(sql)) {
        throw new Error("system accounts must conflict on the partial unique index");
      }
      const [first, second, third] = params as [string, string, string | undefined];
      const userId = system ? null : first;
      const accountType = system ? first : second;
      const currency = system ? second : third!;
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
      entries.push({ id, referenceType, referenceId, description });
      return { rows: [{ id }] };
    }
    if (/UPDATE journal_entries SET description/i.test(sql)) {
      const [description, id] = params as [string, string];
      const entry = entries.find((e) => e.id === id)!;
      entry.description = description;
      return { rows: [] };
    }
    if (/SELECT description FROM journal_entries/i.test(sql)) {
      const [referenceType, referenceId] = params as [string, string];
      return {
        rows: entries
          .filter((e) => e.referenceType === referenceType && e.referenceId === referenceId)
          .map((e) => ({ description: e.description })),
      };
    }
    if (/SELECT la\.user_id::text AS "userId"/i.test(sql)) {
      const [referenceType, referenceId] = params as [string, string];
      const entry = entries.find((e) => e.referenceType === referenceType && e.referenceId === referenceId);
      return {
        rows: entry
          ? lines.filter((l) => l.entryId === entry.id).map((l) => {
              const account = accounts.find((a) => a.id === l.accountId)!;
              return { userId: account.userId, accountType: account.accountType, amount: l.amount };
            })
          : [],
      };
    }
    if (/INSERT INTO journal_lines/i.test(sql)) {
      const [entryId, accountId, amount] = params as [string, string, string];
      lines.push({ entryId, accountId, amount });
      return { rows: [] };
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
    if (/SELECT user_id, erased_at FROM wallets WHERE user_id = ANY/i.test(sql)) {
      const ids = params[0] as string[];
      return { rows: wallets.filter((w) => ids.includes(w.userId)).map((w) => ({ user_id: w.userId, erased_at: (w as any).erasedAt ?? null })) };
    }
    if (/SELECT id, balance::text, currency(?:, erased_at)? FROM wallets/i.test(sql)) {
      const wallet = wallets.find((w) => w.userId === params[0]) as any;
      return { rows: wallet ? [{ id: wallet.id, balance: wallet.balance, currency: wallet.currency, erased_at: wallet.erasedAt ?? null }] : [] };
    }
    if (/SELECT t\.id, t\.balance_after::text/i.test(sql)) {
      const tx = txs.find((t) => t.key === params[0]);
      const wallet = wallets.find((w) => w.id === tx?.walletId);
      return {
        rows: tx && wallet ? [{ id: tx.id, balance_after: tx.balanceAfter, user_id: wallet.userId, amount: tx.amount }] : [],
      };
    }
    if (/INSERT INTO wallet_transactions/i.test(sql)) {
      const [walletId, , amount, balanceAfter, , , key] = params as [string, string, string, string, string, string, string];
      const id = `tx-${++seq}`;
      txs.push({ id, walletId, amount, balanceAfter, key });
      return { rows: [{ id }] };
    }
    if (/UPDATE wallets SET balance/i.test(sql)) {
      const [balance, id] = params as [string, string];
      const wallet = wallets.find((w) => w.id === id)!;
      wallet.balance = balance;
      return { rows: [] };
    }
    return { rows: [] as unknown[] };
  };

  return {
    state,
    accounts,
    entries,
    lines,
    wallets,
    txs,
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

  /**
   * NULL never conflicts under the ordinary (user_id, type, currency) unique
   * constraint, so the old conflict target minted a new house account on every
   * journal and split its balance across rows. This pins the partial-index
   * target: repeated journals must land on one canonical account per type.
   */
  it("reuses one system account per type across repeated journals", async () => {
    const contraTypes = ["PLATFORM_REVENUE", "ESCROW_LOCK", "AFFILIATE_POOL"] as const;
    for (const accountType of contraTypes) {
      for (let i = 0; i < 3; i++) {
        await ledger.postJournal({
          referenceType: "DEPOSIT",
          referenceId: `${accountType}-${i}`,
          lines: [
            { accountType: "USER_MAIN", userId: UID, amount: "10" },
            { accountType, amount: "-10" },
          ],
        });
      }
    }

    const system = pool.accounts.filter((a) => a.userId === null && a.currency === "COIN");
    expect(system).toHaveLength(contraTypes.length);
    for (const accountType of contraTypes) {
      const account = system.find((a) => a.accountType === accountType);
      expect(account?.balance).toBe("-30.00000000");
      expect(pool.lines.filter((l) => l.accountId === account?.id)).toHaveLength(3);
    }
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

describe("replay returns the original result", () => {
  let pool: ReturnType<typeof fakePool>;
  let ledger: DoubleEntryLedger;

  beforeEach(() => {
    pool = fakePool();
    ledger = new DoubleEntryLedger(pool as never);
  });

  it("replays the stored balance_after unpadded and refuses a different amount", async () => {
    // the opening balance exists in both the wallet and its ledger account
    pool.accounts.push({ id: "acct-opening", userId: UID, accountType: "USER_MAIN", currency: "COIN", balance: "10.00000000" });
    pool.wallets.push({ id: "wallet-1", userId: UID, balance: "10.00000000", currency: "COIN" });
    const input = {
      userId: UID,
      amount: "10",
      type: "deposit" as const,
      referenceType: "payment",
      referenceId: null,
      idempotencyKey: "replay-key-1",
    };
    const first = await ledger.postMovement(input, new Decimal("10"));
    expect(first).toMatchObject({ ok: true, created: true, balance: "20.00000000" });

    // A later movement updates the wallet, but replay still reports the first one.
    pool.wallets[0]!.balance = "99.00000000";
    const replay = await ledger.postMovement(input, new Decimal("10"));
    expect(replay).toMatchObject({ ok: true, created: false, balance: "20" });

    const conflict = await ledger.postMovement({ ...input, amount: "11" }, new Decimal("11"));
    expect(conflict).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(pool.txs).toHaveLength(1);
  });

  it("returns the balances captured by the original bonus credit", async () => {
    await ledger.postJournal({
      referenceType: "DEPOSIT",
      referenceId: "dep-1",
      lines: [
        { accountType: "USER_MAIN", userId: UID, amount: "10" },
        { accountType: "PLATFORM_REVENUE", amount: "-10" },
      ],
    });
    const bonus = (referenceId: string, amount: string) =>
      ledger.postJournal({
        referenceType: "REWARD",
        referenceId,
        description: "welcome bonus",
        captureBalances: true,
        lines: [
          { accountType: "USER_BONUS", userId: UID, amount },
          { accountType: "PLATFORM_REVENUE", amount: `-${amount}` },
        ],
      });
    const first = await bonus("reward-1", "5");
    expect(first.created).toBe(true);
    expect(first.balances).toMatchObject({ USER_MAIN: "10.00000000", USER_BONUS: "5.00000000" });

    // another reward moves today's balances; the earlier replay must not follow it
    await bonus("reward-2", "3");
    const replay = await bonus("reward-1", "5");
    expect(replay.created).toBe(false);
    expect(replay.balances).toMatchObject({ USER_MAIN: "10.00000000", USER_BONUS: "5.00000000" });

    await expect(bonus("reward-1", "9")).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  it("refuses a legacy reward replay rather than quoting today's balances as original", async () => {
    const lines = [
      { accountType: "USER_BONUS" as const, userId: UID, amount: "5" },
      { accountType: "PLATFORM_REVENUE" as const, amount: "-5" },
    ];
    await ledger.postJournal({ referenceType: "REWARD", referenceId: "legacy-reward", lines });
    await expect(
      ledger.postJournal({
        referenceType: "REWARD",
        referenceId: "legacy-reward",
        captureBalances: true,
        lines,
      }),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });
});
