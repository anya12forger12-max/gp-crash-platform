import type { Pool } from "pg";
import type { Money } from "@gp/shared-types";
import { toMoney } from "@gp/shared-types";

export interface WalletRow {
  id: string;
  userId: string;
  balance: Money;
  currency: string;
  version: number;
  erasedAt: string | null;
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

/**
 * Opaque keyset cursor. `createdAt` is optional only for a legacy id-only
 * cursor, whose timestamp is resolved from the row before querying.
 */
export interface TransactionCursor {
  createdAt?: string;
  id: string;
}

export class InvalidCursorError extends Error {
  constructor() {
    super("invalid transaction cursor");
    this.name = "InvalidCursorError";
  }
}

const LEGACY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opaque, URL-safe encoding of the last row's full sort key. */
export function encodeTransactionCursor(row: { createdAt: string; id: string }): string {
  return Buffer.from(JSON.stringify({ createdAt: row.createdAt, id: row.id }), "utf8").toString("base64url");
}

/**
 * Parse a cursor without trusting it as SQL. Legacy raw UUIDs are accepted and
 * resolved by the repository; anything else must decode to the full sort key.
 * Malformed cursors are reported to the route as a validation error (400).
 */
export function parseTransactionCursor(raw: string): TransactionCursor {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) throw new InvalidCursorError();
  if (LEGACY_ID.test(raw)) return { id: raw };
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    throw new InvalidCursorError();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new InvalidCursorError();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new InvalidCursorError();
  const { createdAt, id } = parsed as Record<string, unknown>;
  if (
    typeof createdAt !== "string" ||
    typeof id !== "string" ||
    id.length === 0 ||
    Number.isNaN(Date.parse(createdAt))
  ) {
    throw new InvalidCursorError();
  }
  return { createdAt: new Date(createdAt).toISOString(), id };
}

export interface WalletRepository {
  createWallet(userId: string): Promise<WalletRow>;
  findWalletByUser(userId: string): Promise<WalletRow | null>;
  /**
   * Read back the transaction row for an idempotency key.
   *
   * The ledger path writes the journal and the wallet row in one transaction and
   * returns the new balance, but the routes also answer with the ledger entry a
   * client displays. The old single-balance path had that row to hand; this keeps
   * that response shape without reopening a second code path.
   */
  getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null>;
  listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }>;
  findEntryByKey(idempotencyKey: string): Promise<WalletTxRow | null>;
  /** Mark a wallet closed for GDPR erasure. Ledger rows remain retained. */
  eraseWallet(userId: string): Promise<{ erased: boolean; alreadyErased: boolean }>;
}

const sel = "id, wallet_id, type, amount, balance_after, reference_type, reference_id, idempotency_key, created_at";

function rowToWallet(r: Record<string, unknown>): WalletRow {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    balance: toMoney(String(r.balance ?? "0")),
    currency: String(r.currency ?? "COIN"),
    version: Number(r.version ?? 0),
    erasedAt: r.erased_at ? new Date(String(r.erased_at)).toISOString() : null,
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
       RETURNING id, user_id, balance, currency, version, erased_at, created_at, updated_at`,
      [userId],
    );
    if (res.rowCount === 0) {
      const existing = await this.pool.query(
        `SELECT id, user_id, balance, currency, version, erased_at, created_at, updated_at FROM wallets WHERE user_id = $1`,
        [userId],
      );
      return rowToWallet(existing.rows[0] as Record<string, unknown>);
    }
    return rowToWallet(res.rows[0] as Record<string, unknown>);
  }

  async findWalletByUser(userId: string): Promise<WalletRow | null> {
    const res = await this.pool.query(
      `SELECT id, user_id, balance, currency, version, erased_at, created_at, updated_at FROM wallets WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0] ? rowToWallet(res.rows[0] as Record<string, unknown>) : null;
  }

  async getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null> {
    const res = await this.pool.query(`SELECT ${sel} FROM wallet_transactions WHERE idempotency_key = $1`, [key]);
    return res.rows[0] ? rowToTx(res.rows[0] as Record<string, unknown>) : null;
  }

  async listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }> {
    const wallet = await this.findWalletByUser(userId);
    if (!wallet) return { items: [], nextCursor: null };
    const cursor = opts.cursor ? parseTransactionCursor(opts.cursor) : null;
    const params: unknown[] = [wallet.id];
    let sql = `SELECT ${sel} FROM wallet_transactions WHERE wallet_id = $1`;
    if (cursor) {
      // Old clients sent a bare id. Resolve its timestamp so the same composite
      // comparison still applies -- the old `id < cursor` predicate skipped rows
      // whenever several transactions shared a created_at value.
      let createdAt = cursor.createdAt;
      if (!createdAt) {
        const prior = await this.pool.query<{ created_at: Date }>(
          `SELECT created_at FROM wallet_transactions WHERE wallet_id = $1 AND id = $2`,
          [wallet.id, cursor.id],
        );
        const row = prior.rows[0];
        if (!row) return { items: [], nextCursor: null };
        createdAt = new Date(row.created_at).toISOString();
      }
      const first = params.length + 1;
      params.push(createdAt, cursor.id);
      sql += ` AND (created_at, id) < ($${first}::timestamptz, $${first + 1}::uuid)`;
    }
    if (opts.type) {
      params.push(opts.type);
      sql += ` AND type = $${params.length}`;
    }
    params.push(opts.limit + 1);
    sql += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;
    let res;
    try {
      res = await this.pool.query(sql, params);
    } catch (err) {
      // A cursor id that is not a UUID is caller input, not a database fault.
      if (cursor && (err as { code?: string }).code === "22P02") throw new InvalidCursorError();
      throw err;
    }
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

  async eraseWallet(userId: string): Promise<{ erased: boolean; alreadyErased: boolean }> {
    const res = await this.pool.query<{ erased_at: Date | null }>(
      `UPDATE wallets SET erased_at = now(), updated_at = now() WHERE user_id = $1 AND erased_at IS NULL RETURNING erased_at`,
      [userId],
    );
    if (res.rowCount && res.rowCount > 0) return { erased: true, alreadyErased: false };
    const existing = await this.pool.query<{ erased_at: Date | null }>(`SELECT erased_at FROM wallets WHERE user_id = $1`, [userId]);
    if (existing.rowCount === 0) return { erased: false, alreadyErased: false };
    return { erased: true, alreadyErased: true };
  }
}