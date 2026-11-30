import type { Pool, PoolClient } from "pg";
import type Decimal from "decimal.js";
import { toDecimal, toMoney } from "@gp/shared-types";
import { MOVEMENT_REFERENCE_TYPE, movementLines, type MovementType } from "./movement.js";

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
  /**
   * Keep the balances produced by this entry on the journal, so a replay can
   * answer with the *original* result instead of today's balances. Promotional
   * rewards need this: a second claim of the same reward must not report a
   * later bonus payment as if it belonged to the first one.
   */
  captureBalances?: boolean;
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

/** A replayed journal reference named a different owner or amount. */
export class IdempotencyConflictError extends Error {
  constructor(message = "idempotency key already used for a different payload") {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

/** Movement refused because the wallet has been durably closed for erasure. */
export class WalletErasedError extends Error {
  constructor(public readonly userId: string) {
    super("wallet is erased");
    this.name = "WalletErasedError";
  }
}

/**
 * The balance snapshot lives in the journal entry's description so replay stays
 * a plain read: no new table, and no second write that could fail after the
 * money moved. The marker is machine-readable and never produced by the plain
 * human descriptions used elsewhere.
 */
const SNAPSHOT_MARKER = "\n__gp_balance_snapshot_v1__:";

function decodeDescription(description: string | null | undefined): { description: string | null; balances: Record<string, string> | null } {
  if (typeof description !== "string") return { description: null, balances: null };
  const at = description.lastIndexOf(SNAPSHOT_MARKER);
  if (at < 0) return { description, balances: null };
  try {
    const parsed = JSON.parse(description.slice(at + SNAPSHOT_MARKER.length)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad snapshot");
    const balances: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") throw new Error("bad snapshot value");
      balances[key] = value;
    }
    return { description: description.slice(0, at) || null, balances };
  } catch {
    // A description is caller-supplied text; a marker inside it must never turn
    // into a balance that gets reported to a player.
    return { description, balances: null };
  }
}

export class DoubleEntryLedger {
  constructor(private readonly pool: Pool) {}

  /**
   * Resolve (and lazily create) the account ids for one journal entry.
   *
   * Player accounts are unique on (user_id, account_type, currency). System
   * accounts have user_id NULL, and NULL never conflicts in a unique constraint,
   * so they are governed by a separate PARTIAL unique index on
   * (account_type, currency) WHERE user_id IS NULL. The conflict target below
   * must name that index -- the old (user_id, account_type, currency) target
   * never matched and minted a fresh house account on every journal.
   */
  private async ensureAccounts(client: PoolClient, lines: JournalLineInput[], currency: string): Promise<string[]> {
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
           ON CONFLICT (account_type, currency) WHERE user_id IS NULL DO UPDATE SET updated_at = now()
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

  /** Compare a replay's lines with the journal's, by owner/account/amount. */
  private static sameLines(
    expected: JournalLineInput[],
    stored: Array<{ userId: string | null; accountType: string; amount: string }>,
  ): boolean {
    if (expected.length !== stored.length) return false;
    const normalise = (line: { userId?: string | null; accountType: string; amount: string }) =>
      `${line.userId ?? ""}|${line.accountType}|${toDecimal(line.amount).toFixed(8)}`;
    const a = expected.map(normalise).sort();
    const b = stored.map(normalise).sort();
    return a.every((value, i) => value === b[i]);
  }

  /** All of a player's balances as they stand inside the caller's transaction. */
  private async capturedBalances(client: PoolClient, userId: string, currency: string): Promise<Record<string, string>> {
    const res = await client.query<{ accountType: string; balance: string }>(
      `SELECT account_type AS "accountType", balance::text AS balance
         FROM ledger_accounts
        WHERE user_id = $1 AND currency = $2 AND account_type IN ('USER_MAIN','USER_BONUS','ESCROW_LOCK')`,
      [userId, currency],
    );
    const out: Record<string, string> = {
      USER_MAIN: pad8(0),
      USER_BONUS: pad8(0),
      ESCROW_LOCK: pad8(0),
    };
    for (const row of res.rows) out[row.accountType] = pad8(row.balance);
    return out;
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

      const userIds = [...new Set(input.lines.flatMap((line) => (line.userId ? [line.userId] : [])))];
      if (userIds.length > 0) {
        const wallets = await client.query<{ user_id: string; erased_at: Date | null }>(
          `SELECT user_id, erased_at FROM wallets WHERE user_id = ANY($1::uuid[]) FOR UPDATE`,
          [userIds],
        );
        const erased = wallets.rows.find((row) => row.erased_at);
        if (erased) {
          throw new WalletErasedError(erased.user_id);
        }
      }

      // lock the touched accounts in a deterministic order, so two concurrent
      // movements touching the same pair cannot deadlock
      const ids = await this.ensureAccounts(client, input.lines, currency);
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
        // Already posted. A replay with a different owner or amount is not a
        // replay at all -- it is a second, conflicting use of the reference --
        // so refuse it before answering with anybody's balances.
        const stored = await client.query<{ description: string | null }>(
          `SELECT description FROM journal_entries WHERE reference_type = $1 AND reference_id = $2`,
          [input.referenceType, input.referenceId],
        );
        const decoded = decodeDescription(stored.rows[0]?.description);
        if (input.captureBalances) {
          const original = await client.query<{ userId: string | null; accountType: string; amount: string }>(
            `SELECT la.user_id::text AS "userId", la.account_type AS "accountType", l.amount::text AS amount
               FROM journal_lines l
               JOIN journal_entries je ON je.id = l.journal_entry_id
               JOIN ledger_accounts la ON la.id = l.account_id
              WHERE je.reference_type = $1 AND je.reference_id = $2
              ORDER BY l.id`,
            [input.referenceType, input.referenceId],
          );
          if (!DoubleEntryLedger.sameLines(input.lines, original.rows)) {
            throw new IdempotencyConflictError("journal reference already used for a different owner or amount");
          }
          if (!decoded.balances) {
            // An entry written before snapshots existed cannot answer with its
            // original balances. Current balances would be a lie, so refuse.
            throw new IdempotencyConflictError("journal entry has no original balance snapshot");
          }
        }
        await client.query("COMMIT");
        const balances = await this.balancesFor(input.lines, currency);
        return {
          entryId: "",
          created: false,
          balances: decoded.balances ? { ...balances, ...decoded.balances } : balances,
        };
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

      // Snapshot the balances this entry produced *before* committing. Reading
      // them after commit would let a later movement overwrite what a replay
      // reports, which is the exact bug bonus replay exists to avoid.
      let captured: Record<string, string> | null = null;
      if (input.captureBalances) {
        const owner = input.lines.find((line) => line.userId)?.userId;
        if (owner) {
          captured = await this.capturedBalances(client, owner, currency);
          const storedDescription = `${input.description ?? ""}${SNAPSHOT_MARKER}${JSON.stringify(captured)}`;
          await client.query("UPDATE journal_entries SET description = $1 WHERE id = $2", [storedDescription, entryId]);
        }
      }

      await client.query("COMMIT");
      return { entryId, created: true, balances: captured ?? (await this.balancesFor(input.lines, currency)) };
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
  /**
   * The denomination a player's ledger accounts are in, taken from their wallet row.
   *
   * This must not be guessed. Accounts are created with the wallet row's currency (see
   * `postMovement`), so a reader that assumes a currency can silently read nothing --
   * which is exactly what happened: the reader assumed COIN while wallets defaulted to
   * INR, and every balance that had moved through the wallet row read as zero.
   */
  async currencyOf(userId: string): Promise<string> {
    const res = await this.pool.query<{ currency: string }>(
      "SELECT currency FROM wallets WHERE user_id = $1",
      [userId],
    );
    // no wallet row: COIN is the platform's internal credits currency, and the migration
    // that aligned the two made it the column default everywhere
    return res.rows[0]?.currency ?? "COIN";
  }

  async balancesForUser(userId: string, currency?: string): Promise<Record<AccountType, string>> {
    const res = await this.pool.query<{ accountType: AccountType; balance: string }>(
      `SELECT account_type AS "accountType", balance::text AS balance
       FROM ledger_accounts
       WHERE user_id = $1 AND currency = $2 AND account_type IN ('USER_MAIN','USER_BONUS','ESCROW_LOCK')`,
      [userId, currency ?? (await this.currencyOf(userId))],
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
  async postMovement(input: MovementInput, signed: Decimal): Promise<MovementResult> {
    const delta = toDecimal(signed);

    // Shape the entry before touching the database, so an unmapped movement type
    // is a programming error raised at the boundary rather than a silent
    // "no journal required".
    const lines = movementLines(input.type, input.userId, delta) as JournalLineInput[];
    DoubleEntryLedger.checkBalanced(lines);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      // An idempotency key is global, but the wallet row is not: two different
      // players using one key would lock two different rows and both pass the
      // replay probe below. Take a transaction-scoped lock on the *key* first,
      // then the wallet row -- the per-wallet FOR UPDATE ordering is unchanged,
      // so concurrent debits for one player still serialise as before.
      // The fixed first argument namespaces these locks away from advisory
      // locks owned by other services.
      await client.query("SELECT pg_advisory_xact_lock(1196046931::int, hashtext($1)::int)", [input.idempotencyKey]);

      // The wallet row, locked: the same FOR UPDATE the old path took, so
      // concurrent debits still serialise on the player's own row.
      const wres = await client.query<{ id: string; balance: string; currency: string; erased_at: Date | null }>(
        `SELECT id, balance::text, currency, erased_at FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [input.userId],
      );
      const wrow = wres.rows[0];
      if (!wrow) {
        await client.query("ROLLBACK");
        return { ok: false, created: false, code: "NO_WALLET", message: "wallet not found" };
      }
      if (wrow.erased_at) {
        await client.query("ROLLBACK");
        return { ok: false, created: false, code: "WALLET_ERASED", message: "wallet is erased" };
      }

      /**
       * Replay probe -- after the row lock, deliberately.
       *
       * It used to run first, before `FOR UPDATE`. That ordering is the bug: the probe is
       * a plain read, so two concurrent movements carrying the same idempotency key both saw
       * "nothing here yet", then serialised on the wallet row and both went on to insert.
       * The second collided with the unique index on `wallet_transactions.idempotency_key`
       * and surfaced as an internal error, so a player whose movement had already succeeded
       * was told it had failed.
       *
       * The unique index is the only thing standing between this and a double spend --
       * remove it and both inserts succeed. Taking the lock first makes the probe
       * authoritative: the second transaction blocks until the first commits, then sees
       * the movement and replays it rather than colliding with it.
       */
      // The journal is written in the same transaction as the money, so it is the
      // authority on "has this already happened".
      const prior = await client.query<{ id: string; balance_after: string; user_id: string; amount: string }>(
        `SELECT t.id, t.balance_after::text, w.user_id, t.amount::text
           FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id
          WHERE t.idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (prior.rows[0]) {
        // The idempotency key is global, so a replay naming a *different* owner
        // or amount must be refused rather than answered. Returning the stored
        // balance unchecked would hand one player's balance to another caller
        // that guessed or reused a key, and quoting a different amount as the
        // result of the original movement is just as false.
        if (
          prior.rows[0].user_id !== input.userId ||
          !toDecimal(prior.rows[0].amount).eq(delta)
        ) {
          await client.query("ROLLBACK");
          return {
            ok: false,
            created: false,
            code: "IDEMPOTENCY_CONFLICT",
            message: "idempotency key already used for a different owner or amount",
          };
        }
        await client.query("COMMIT");
        return {
          ok: true,
          created: false,
          // NUMERIC renders 8dp; the REST contract's canonical money string is
          // unpadded. The stored balance_after is the authority, and no later
          // movement may replace it in a replay response.
          balance: toMoney(toDecimal(prior.rows[0].balance_after)),
          entryId: prior.rows[0].id,
        };
      }

      const next = toDecimal(wrow.balance).plus(delta);
      if (next.lt(0)) {
        await client.query("ROLLBACK");
        return { ok: false, created: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
      }

      const ids = await this.ensureAccounts(client, lines, wrow.currency);
      const ordered = [...ids].sort();
      await client.query(
        `SELECT id FROM ledger_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [ordered],
      );
      // The journal entry id is not returned here: callers resolve the movement
      // by idempotency key and read the wallet transaction row, and the
      // cross-check below reads the ledger balance directly.
      await this.writeJournal(client, input.idempotencyKey, lines, ids, {
        referenceType: MOVEMENT_REFERENCE_TYPE,
        description: input.type,
      });

      await client.query(
        `UPDATE wallets SET balance = $1, version = version + 1, updated_at = now() WHERE id = $2`,
        [next.toFixed(8), wrow.id],
      );
      const tx = await client.query<{ id: string }>(
        `INSERT INTO wallet_transactions
           (id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key)
         VALUES (gen_random_uuid(), $1, $2, $3::numeric, $4::numeric, $5, $6, $7)
         RETURNING id`,
        [wrow.id, input.type, delta.toFixed(8), next.toFixed(8), input.referenceType, input.referenceId, input.idempotencyKey],
      );

      // The cross-check. If the two disagree, a migration is incomplete or a
      // balance predates the ledger, and neither figure can be trusted, so
      // nothing is written.
      const led = await client.query<{ balance: string }>(
        `SELECT balance::text AS balance FROM ledger_accounts WHERE id = $1`,
        [ids[0]!],
      );
      const journalBalance = led.rows[0]?.balance ?? "0";
      if (!toDecimal(journalBalance).eq(next)) {
        await client.query("ROLLBACK");
        throw new LedgerDriftError(journalBalance, next.toFixed(8));
      }

      await client.query("COMMIT");
      return { ok: true, created: true, balance: next.toFixed(8), entryId: tx.rows[0]!.id };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (err instanceof InsufficientFundsError) {
        return { ok: false, created: false, code: "INSUFFICIENT_FUNDS", message: err.message };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Write one journal entry and apply its lines, on a caller's transaction.
   *
   * Extracted so the bonus path and the movement path share the posting
   * sequence. Duplicating it would mean two places to fix the next time the
   * balance rule changes.
   */
  private async writeJournal(
    client: PoolClient,
    referenceId: string,
    lines: JournalLineInput[],
    ids: string[],
    meta: { referenceType: string; description?: string },
  ): Promise<string> {
    const entry = await client.query<{ id: string }>(
      `INSERT INTO journal_entries (reference_type, reference_id, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (reference_type, reference_id) DO NOTHING
       RETURNING id`,
      [meta.referenceType, referenceId, meta.description ?? null],
    );
    if (entry.rows.length === 0) {
      throw new Error(`journal reference "${referenceId}" is already used in this transaction`);
    }
    const entryId = entry.rows[0]!.id;
    for (let i = 0; i < lines.length; i++) {
      await client.query(
        `INSERT INTO journal_lines (journal_entry_id, account_id, amount) VALUES ($1, $2, $3::numeric)`,
        [entryId, ids[i]!, lines[i]!.amount],
      );
      await client.query(
        `UPDATE ledger_accounts SET balance = balance + $2::numeric, updated_at = now() WHERE id = $1`,
        [ids[i]!, lines[i]!.amount],
      );
    }
    return entryId;
  }
}


/** The result of a movement, shaped so the routes do not care which path ran it. */
export interface MovementResult {
  ok: boolean;
  created: boolean;
  code?: string;
  message?: string;
  balance?: string;
  entryId?: string;
}

/**
 * The ledger and the wallet read model disagreed inside a transaction.
 *
 * Never expected. If it happens neither number can be trusted, so the transaction
 * is rolled back rather than committing a plausible-looking balance that quietly
 * contradicts the books.
 */
export class LedgerDriftError extends Error {
  constructor(public readonly journalBalance: string, public readonly walletBalance: string) {
    super(`ledger says ${journalBalance} but the wallet says ${walletBalance}`);
    this.name = "LedgerDriftError";
  }
}

export interface MovementInput {
  userId: string;
  amount: string;
  type: MovementType;
  referenceType: string;
  referenceId: string | null;
  idempotencyKey: string;
}
