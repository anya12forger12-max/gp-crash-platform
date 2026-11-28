import type { Pool } from "pg";
import type { Money } from "@gp/shared-types";
import { toMoney, toDecimal } from "@gp/shared-types";

/**
 * Ledger pages are ordered by `(created_at DESC, id DESC)`, so the cursor must
 * carry both columns. UUID ids are random, so an id-only cursor skips or repeats
 * rows whenever several movements share a timestamp -- which is common for the
 * debits and credits of one movement.
 */
export function encodeTransactionCursor(tx: Pick<WalletTxRow, "createdAt" | "id">): string {
  return `${tx.createdAt}|${tx.id}`;
}

/** Returns null for a cursor this service did not issue (including legacy id-only cursors). */
export function decodeTransactionCursor(cursor: string): { createdAt: string; id: string } | null {
  const sep = cursor.indexOf("|");
  if (sep <= 0) return null;
  const createdAt = cursor.slice(0, sep);
  const id = cursor.slice(sep + 1);
  if (!id || Number.isNaN(Date.parse(createdAt))) return null;
  return { createdAt, id };
}

export interface WalletRow {
  id: string;
  userId: string;
  balance: Money;
  currency: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface WalletTxRow {
  id: string;
  walletId: string;
  type:
    | "deposit"
    | "withdrawal"
    | "withdrawal_reversal"
    | "bet"
    | "bet_refund"
    | "payout"
    | "rakeback"
    | "referral_commission"
    | "adjustment";
  amount: Money; // signed: negative = debit
  balanceAfter: Money;
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string;
  createdAt: string;
}

export interface WalletMovementInput {
  userId: string;
  amount: Money; // positive magnitude (unsigned)
  type: WalletTxRow["type"];
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string;
}

export type WalletMovementResult =
  | { ok: true; entry: WalletTxRow; wallet: WalletRow }
  | { ok: false; code: "INSUFFICIENT_FUNDS"; message: string }
  | { ok: false; code: "NO_WALLET"; message: string }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; message: string };

export interface WalletRepoResult {
  wallet: WalletRow | null;
  entry: WalletTxRow | null;
}

export interface WalletRepository {
  createWallet(userId: string): Promise<WalletRow>;
  findWalletByUser(userId: string): Promise<WalletRow | null>;
  /** Close a wallet on account erasure. Returns false when no wallet exists. */
  closeWallet(userId: string): Promise<boolean>;
  isWalletClosed(userId: string): Promise<boolean>;
  /** Atomically apply a debit or credit. `signed` is negative for debit, positive for credit. */
  applyMovement(input: WalletMovementInput, signed: Money): Promise<WalletMovementResult>;
  /**
   * Read back the transaction row for an idempotency key.
   *
   * The ledger path writes the journal and the wallet row in one transaction and
   * returns the new balance, but the routes also answer with the ledger entry a
   * client displays. The old single-balance path had that row to hand; this keeps
   * that response shape without reopening a second code path.
   */
  getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null>;
  /**
   * Optional: resolve the owner of a wallet id. The signed Aviator rollback
   * body carries no player id, so a known original debit is resolved through its
   * wallet row when the repository can answer that question. Implementations
   * that do not need it remain compatible.
   */
  findUserByWalletId?(walletId: string): Promise<string | null>;
  listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }>;
  findEntryByKey(idempotencyKey: string): Promise<WalletTxRow | null>;
}

const sel = "id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key, created_at";

function rowToWallet(r: Record<string, unknown>): WalletRow {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    balance: toMoney(String(r.balance ?? "0")),
    currency: String(r.currency ?? "COIN"),
    version: Number(r.version ?? 0),
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

function rowToTx(r: Record<string, unknown>): WalletTxRow {
  return {
    id: String(r.id),
    walletId: String(r.wallet_id),
    type: String(r.type) as WalletTxRow["type"],
    amount: toMoney(String(r.amount ?? "0")),
    balanceAfter: toMoney(String(r.balance_after ?? "0")),
    referenceType: r.reference_type === null ? null : String(r.reference_type),
    referenceId: r.reference_id === null ? null : String(r.reference_id),
    idempotencyKey: String(r.idempotency_key),
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

export class PgWalletRepository implements WalletRepository {
  constructor(private readonly pool: Pool) {}

  async createWallet(userId: string): Promise<WalletRow> {
    const res = await this.pool.query(
      `INSERT INTO wallets (id, user_id, balance, version, created_at, updated_at)
       -- currency is deliberately omitted so the column default decides it. It used to be
       -- hardcoded 'INR' here, which overrode that default and so survived the migration
       -- that aligned every other INR to COIN: the ledger accounts are denominated in the
       -- wallet row's currency, so a wallet born 'INR' made its balances unreadable to a
       -- reader that asks for the platform's credits currency. One place decides now.
       VALUES (gen_random_uuid(), $1, 0, 0, now(), now())
       ON CONFLICT (user_id) DO NOTHING
       RETURNING id, user_id, balance, currency, version, created_at, updated_at`,
      [userId],
    );
    if (res.rowCount === 0) {
      const existing = await this.pool.query(
        `SELECT id, user_id, balance, currency, version, created_at, updated_at FROM wallets WHERE user_id = $1`,
        [userId],
      );
      return rowToWallet(existing.rows[0] as Record<string, unknown>);
    }
    return rowToWallet(res.rows[0] as Record<string, unknown>);
  }

  async findWalletByUser(userId: string): Promise<WalletRow | null> {
    const res = await this.pool.query(
      `SELECT id, user_id, balance, currency, version, created_at, updated_at FROM wallets WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0] ? rowToWallet(res.rows[0] as Record<string, unknown>) : null;
  }

  async closeWallet(userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE wallets SET closed_at = now(), updated_at = now()
       WHERE user_id = $1 AND closed_at IS NULL RETURNING id`,
      [userId],
    );
    if (res.rowCount) return true;
    const exists = await this.pool.query(`SELECT 1 FROM wallets WHERE user_id = $1`, [userId]);
    return Boolean(exists.rowCount);
  }

  async isWalletClosed(userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM wallets WHERE user_id = $1 AND closed_at IS NOT NULL`,
      [userId],
    );
    return Boolean(res.rowCount);
  }

  async getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null> {
    const res = await this.pool.query(`SELECT ${sel} FROM wallet_transactions WHERE idempotency_key = $1`, [key]);
    return res.rows[0] ? rowToTx(res.rows[0] as Record<string, unknown>) : null;
  }

  async findUserByWalletId(walletId: string): Promise<string | null> {
    const res = await this.pool.query<{ user_id: string }>("SELECT user_id FROM wallets WHERE id = $1", [walletId]);
    return res.rows[0]?.user_id ?? null;
  }

  async applyMovement(input: WalletMovementInput, signed: Money): Promise<WalletMovementResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(`SELECT ${sel} FROM wallet_transactions WHERE idempotency_key = $1`, [
        input.idempotencyKey,
      ]);
      if (existing.rows[0]) {
        const stored = rowToTx(existing.rows[0] as Record<string, unknown>);
        // The key is globally unique; a replay for a different user must be a caller bug,
        // not a silent wrong-wallet entry.
        const target = await client.query("SELECT id FROM wallets WHERE user_id = $1", [input.userId]);
        if (!target.rows[0]) {
          await client.query("ROLLBACK");
          return { ok: false, code: "NO_WALLET", message: "wallet not found" };
        }
        if (stored.walletId !== String(target.rows[0].id)) {
          await client.query("ROLLBACK");
          return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: "idempotency key already used for a different user" };
        }
        await client.query("COMMIT");
        const wallet = await this.findWalletByUser(input.userId);
        if (!wallet) throw new Error("wallet vanished after idempotent probe");
        return { ok: true, entry: stored, wallet };
      }

      const wres = await client.query(
        `SELECT id, user_id, balance, currency, version, created_at, updated_at FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [input.userId],
      );
      const wrow = wres.rows[0] as Record<string, unknown> | undefined;
      if (!wrow) {
        await client.query("ROLLBACK");
        return { ok: false, code: "NO_WALLET", message: "wallet not found" };
      }

      const balance = toDecimal(String(wrow.balance ?? "0"));
      const delta = toDecimal(signed);
      const next = balance.plus(delta);
      if (next.lt(0)) {
        await client.query("ROLLBACK");
        return { ok: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
      }

      const updated = await client.query(
        `UPDATE wallets SET balance = $1, version = version + 1, updated_at = now()
         WHERE id = $2 RETURNING id, user_id, balance, currency, version, created_at, updated_at`,
        [next.toString(), wrow.id],
      );

      const tx = await client.query(
        `INSERT INTO wallet_transactions (id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, now())
         RETURNING ${sel}`,
        [wrow.id, input.type, signed, next.toString(), input.referenceType, input.referenceId, input.idempotencyKey],
      );

      await client.query("COMMIT");
      return {
        ok: true,
        entry: rowToTx(tx.rows[0] as Record<string, unknown>),
        wallet: rowToWallet(updated.rows[0] as Record<string, unknown>),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }> {
    const wallet = await this.findWalletByUser(userId);
    if (!wallet) return { items: [], nextCursor: null };
    const params: unknown[] = [wallet.id];
    let sql = `SELECT ${sel} FROM wallet_transactions WHERE wallet_id = $1`;
    if (opts.cursor) {
      const decoded = decodeTransactionCursor(opts.cursor);
      if (!decoded) return { items: [], nextCursor: null };
      const at = params.push(decoded.createdAt);
      const id = params.push(decoded.id);
      // Row-value comparison is the same predicate as the ORDER BY. Comparing
      // only `id` broke every page boundary where timestamps tied.
      sql += ` AND (created_at < $${at} OR (created_at = $${at} AND id < $${id}))`;
    }
    if (opts.type) {
      params.push(opts.type);
      sql += ` AND type = $${params.length}`;
    }
    params.push(opts.limit + 1);
    sql += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;
    const res = await this.pool.query(sql, params);
    const rows = res.rows.map((r) => rowToTx(r as Record<string, unknown>));
    const items = rows.slice(0, opts.limit);
    const last = items[items.length - 1];
    const nextCursor = rows.length > opts.limit && last ? encodeTransactionCursor(last) : null;
    return { items, nextCursor };
  }

  async findEntryByKey(idempotencyKey: string): Promise<WalletTxRow | null> {
    const res = await this.pool.query(`SELECT ${sel} FROM wallet_transactions WHERE idempotency_key = $1`, [idempotencyKey]);
    return res.rows[0] ? rowToTx(res.rows[0] as Record<string, unknown>) : null;
  }
}