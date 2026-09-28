import type { Pool, PoolClient } from "pg";
import { toDecimal, toMoney } from "@gp/shared-types";

/**
 * Double-entry posting.
 *
 * Every movement is a journal entry with at least two lines whose signed amounts
 * sum to zero. The database enforces the balance invariant with a deferred
 * constraint trigger, so this module's job is to *construct* balanced entries and
 * to make the whole thing idempotent — not to be the only thing standing between
 * the ledger and an unbalanced entry.
 *
 * Sign convention, from the prompt: positive credits an account, negative debits
 * it. A deposit is +amount to the player's USER_MAIN and -amount to
 * PLATFORM_REVENUE, because money enters the system from outside and the
 * contra-account is the house.
 */

/**
 * Canonical 8dp rendering.
 *
 * `toMoney` normalises to 8 decimal *places* but does not pad, so it returns "0"
 * where a NUMERIC(20,8) column renders "0.00000000". Values crossing the ledger
 * boundary are padded so a balance read back matches what was written.
 */
export function pad8(value: string | number | { toFixed: (n: number) => string }): string {
  return toDecimal(value as never).toFixed(8);
}

export const ACCOUNT_TYPES = [
  "USER_MAIN",
  "USER_BONUS",
  "ESCROW_LOCK",
  "PLATFORM_REVENUE",
  "AFFILIATE_POOL",
] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export interface JournalLineInput {
  accountType: AccountType;
  /** signed: positive credits, negative debits */
  amount: string;
  /** for a player account; omit for a system account */
  userId?: string;
}

export interface PostJournalInput {
  referenceType: string;
  referenceId: string;
  description?: string;
  lines: JournalLineInput[];
  /**
   * For a withdrawal: the debited account must hold enough. A bonus balance is
   * NOT withdrawable, so this is checked per-account rather than by summing a
   * player's total -- otherwise bonus funds would become an indirect withdrawal
   * route, which is the exact loophole a separated bonus account exists to close.
   */
  requireSufficientFunds?: boolean;
}

export interface PostJournalResult {
  entryId: string;
  created: boolean;
  balances: Record<string, string>;
}

export class UnbalancedJournalError extends Error {
  constructor(public readonly total: string) {
    super(`journal lines must sum to zero, got ${total}`);
    this.name = "UnbalancedJournalError";
  }
}

export class InsufficientFundsError extends Error {
  constructor(public readonly accountType: string, public readonly required: string, public readonly available: string) {
    super(`insufficient ${accountType}: need ${required}, have ${available}`);
    this.name = "InsufficientFundsError";
  }
}

export class DoubleEntryLedger {
  constructor(private readonly pool: Pool) {}

  /** resolve (and lazily create) the account ids for one journal entry */
  private async accountIds(client: PoolClient, lines: JournalLineInput[], currency: string): Promise<string[]> {
    const ids: string[] = [];
    for (const line of lines) {
      if (line.userId) {
        const res = await client.query<{ id: string }>(
          `INSERT INTO ledger_accounts (user_id, account_type, currency, balance)
           VALUES ($1, $2, $3, 0)
           ON CONFLICT (user_id, account_type, currency) DO UPDATE SET updated_at = now()
           RETURNING id`,
          [line.userId, line.accountType, currency],
        );
        ids.push(res.rows[0]!.id);
      } else {
        const res = await client.query<{ id: string }>(
          `INSERT INTO ledger_accounts (user_id, account_type, currency, balance)
           VALUES (NULL, $1, $2, 0)
           ON CONFLICT (user_id, account_type, currency) DO UPDATE SET updated_at = now()
           RETURNING id`,
          [line.accountType, currency],
        );
        ids.push(res.rows[0]!.id);
      }
    }
    return ids;
  }

  private static checkBalanced(lines: JournalLineInput[]): void {
    const total = lines.reduce((sum, l) => sum.plus(toDecimal(l.amount)), toDecimal("0"));
    if (!total.isZero()) throw new UnbalancedJournalError(total.toFixed(8));
  }

  /**
   * Post a balanced journal, idempotently on (referenceType, referenceId).
   *
   * The unique constraint on the reference means a retried movement returns the
   * original entry rather than moving the money twice, so this is safe to call
   * from an at-least-once event consumer.
   */
  async postJournal(input: PostJournalInput, currency = "COIN"): Promise<PostJournalResult> {
    // count first: a one-line entry is a more specific mistake than an
    // unbalanced one, and the more specific diagnosis is the useful one
    if (input.lines.length < 2) {
      throw new UnbalancedJournalError(`a journal entry needs at least two lines, got ${input.lines.length}`);
    }
    DoubleEntryLedger.checkBalanced(input.lines);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      // lock the touched accounts in a deterministic order, so two concurrent
      // movements touching the same pair cannot deadlock
      const ids = await this.accountIds(client, input.lines, currency);
      const ordered = [...ids].sort();
      await client.query(`SELECT id FROM ledger_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ordered]);

      if (input.requireSufficientFunds) {
        for (const line of input.lines) {
          if (toDecimal(line.amount).gte(0)) continue; // a credit cannot overdraw
          const res = await client.query<{ balance: string }>(
            "SELECT balance::text AS balance FROM ledger_accounts WHERE id = $1",
            [ids[input.lines.indexOf(line)]!],
          );
          const available = res.rows[0]?.balance ?? "0";
          if (toDecimal(available).lt(toDecimal(line.amount).abs())) {
            throw new InsufficientFundsError(line.accountType, toMoney(toDecimal(line.amount).abs()), available);
          }
        }
      }

      const entry = await client.query<{ id: string }>(
        `INSERT INTO journal_entries (reference_type, reference_id, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (reference_type, reference_id) DO NOTHING
         RETURNING id`,
        [input.referenceType, input.referenceId, input.description ?? null],
      );

      if (entry.rows.length === 0) {
        // already posted: replay the balances and report created=false
        await client.query("COMMIT");
        return { entryId: "", created: false, balances: await this.balancesFor(input.lines, currency) };
      }

      const entryId = entry.rows[0]!.id;
      for (let i = 0; i < input.lines.length; i++) {
        await client.query(
          `INSERT INTO journal_lines (journal_entry_id, account_id, amount) VALUES ($1, $2, $3::numeric)`,
          [entryId, ids[i]!, input.lines[i]!.amount],
        );
      }
      // apply the lines to the account balances
      for (let i = 0; i < input.lines.length; i++) {
        await client.query(
          `UPDATE ledger_accounts
           SET balance = balance + $2::numeric, updated_at = now()
           WHERE id = $1`,
          [ids[i]!, input.lines[i]!.amount],
        );
      }

      await client.query("COMMIT");
      return { entryId, created: true, balances: await this.balancesFor(input.lines, currency) };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async balancesFor(lines: JournalLineInput[], currency: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const line of lines) {
      if (!line.userId) continue;
      const res = await this.pool.query<{ balance: string }>(
        `SELECT balance::text AS balance FROM ledger_accounts
         WHERE user_id = $1 AND account_type = $2 AND currency = $3`,
        [line.userId, line.accountType, currency],
      );
      out[line.accountType] = pad8(res.rows[0]?.balance ?? "0");
    }
    return out;
  }

  /** every account a player holds, so a withdrawal can be shown to draw only on main */
  async balancesForUser(userId: string, currency = "COIN"): Promise<Record<AccountType, string>> {
    const res = await this.pool.query<{ accountType: AccountType; balance: string }>(
      `SELECT account_type AS "accountType", balance::text AS balance
       FROM ledger_accounts
       WHERE user_id = $1 AND currency = $2 AND account_type IN ('USER_MAIN','USER_BONUS','ESCROW_LOCK')`,
      [userId, currency],
    );
    const zero = "0.00000000";
    const out = { USER_MAIN: zero, USER_BONUS: zero, ESCROW_LOCK: zero } as Record<AccountType, string>;
    for (const row of res.rows) out[row.accountType] = pad8(row.balance);
    return out;
  }

  /**
   * Wager bonus credit against real stake.
   *
   * Bonuses are spent before cash, so a wager debits USER_BONUS first and only
   * the remainder hits USER_MAIN. This is what "non-withdrawable" means in
   * practice: the player cannot turn bonus funds into cash at the withdrawal
   * step, they can only play with them.
   */
  async debitBonusFirst(input: {
    userId: string;
    amount: string;
    referenceId: string;
    referenceType: string;
  }): Promise<{ bonusUsed: string; mainUsed: string }> {
    const balances = await this.balancesForUser(input.userId);
    const want = toDecimal(input.amount);
    const bonusUsed = pad8(toDecimal(balances.USER_BONUS).lt(want) ? balances.USER_BONUS : want);
    const mainUsed = pad8(want.minus(toDecimal(bonusUsed)));
    const lines: JournalLineInput[] = [
      { accountType: "USER_MAIN", userId: input.userId, amount: pad8(toDecimal(mainUsed).neg()) },
    ];
    if (toDecimal(bonusUsed).gt(0)) {
      lines.push({ accountType: "USER_BONUS", userId: input.userId, amount: pad8(toDecimal(bonusUsed).neg()) });
    }
    // the platform revenue account is the contra for wagers that are lost; for a
    // wager in flight the stake itself is the liability, so the contra is the
    // round escrow. Kept as PLATFORM_REVENUE here and reconciled at settlement.
    lines.push({ accountType: "PLATFORM_REVENUE", amount: pad8(want) });
    await this.postJournal({
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      description: "wager: bonus credit spent first",
      lines,
      requireSufficientFunds: true,
    });
    return { bonusUsed, mainUsed };
  }
}
