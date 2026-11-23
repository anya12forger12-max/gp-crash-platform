import type { Pool } from "pg";
import type { PaymentStatus } from "./payment.js";

export interface PaymentRow {
  id: string;
  userId: string;
  direction: "deposit" | "withdrawal";
  method: "crypto" | "fiat";
  currency: string;
  amount: string;
  status: PaymentStatus;
  provider: string;
  providerRef: string | null;
  cryptoAddress: string | null;
  txHash: string | null;
  confirmations: number;
  destination: Record<string, unknown> | null;
  reviewedBy: string | null;
  firstApproverId: string | null;
  secondApproverId: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePaymentInput {
  id?: string;
  userId: string;
  direction: "deposit" | "withdrawal";
  method: "crypto" | "fiat";
  currency: string;
  amount: string;
  status: PaymentStatus;
  provider: string;
  providerRef?: string | null;
  cryptoAddress?: string | null;
  destination?: Record<string, unknown> | null;
  idempotencyKey?: string | null;
}

export interface RecordWebhookInput {
  provider: string;
  eventId: string;
  payload: Record<string, unknown>;
}

/**
 * Statuses that represent money actually requested or moved on a withdrawal.
 * Rejected and failed requests must not lower a player's velocity score.
 */
export const RISK_WITHDRAWAL_STATUSES: readonly PaymentStatus[] = [
  "approved", "awaiting_approval", "awaiting_second_approval", "completed",
];
/** Only confirmed money counts as a deposit for the turnover ratio. */
export const RISK_DEPOSIT_STATUSES: readonly PaymentStatus[] = ["confirmed", "completed"];

/** Aggregates used by `scoreWithdrawal`; money is always canonical decimal text. */
export interface WithdrawalRiskStats {
  withdrawalsLast24h: number;
  withdrawnLast24h: string;
  depositedLast30d: string;
}

export interface PaymentRepository {
  create(input: CreatePaymentInput): Promise<PaymentRow>;
  findById(id: string): Promise<PaymentRow | null>;
  findByIdempotencyKey(key: string): Promise<PaymentRow | null>;
  listByUser(userId: string, limit: number, offset: number): Promise<PaymentRow[]>;
  listByStatus(status: PaymentStatus, limit: number): Promise<PaymentRow[]>;
  setStatus(id: string, status: PaymentStatus, extra?: { txHash?: string; confirmations?: number; providerRef?: string }): Promise<PaymentRow | null>;
  setReviewedBy(id: string, adminId: string): Promise<void>;
  setFirstApprover(id: string, adminId: string): Promise<void>;
  setSecondApprover(id: string, adminId: string): Promise<void>;
  /**
   * Reserve the next derivation index and store the address, in one locked step.
   *
   * The previous shape was `countAddressForUser` followed by `addAddress`, and
   * that is a race: concurrent deposits all read the same count and therefore
   * derived the same index. The derivation is deterministic, so the same index
   * yields the *same address*, and because `crypto_addresses.address` is unique
   * the second insert died with a unique violation that nothing handled. The
   * integrity was protected by the constraint; the availability was not -- a
   * player who double-clicked Deposit got one success and one 500.
   *
   * The derivation is passed in rather than called before the reservation,
   * because the address depends on the index: deriving outside the lock would
   * leave a window in which a concurrent caller could take the same index. It
   * stays a callback so this module never has to know how an address is derived.
   *
   * A per-(player, coin, network) transaction-scoped advisory lock serialises
   * issuance for that key while leaving different players, coins and networks
   * fully concurrent. The unique constraint remains as the backstop, so anything
   * that bypassed the lock would still fail loudly rather than hand two payments
   * one address.
   */
  allocateAddress(
    input: { userId: string; coin: string; network: string },
    derive: (index: number) => string,
  ): Promise<{ index: number; address: string }>;
  countAddressForUser(userId: string, coin: string, network: string): Promise<number>;
  addAddress(input: { userId: string; coin: string; network: string; address: string; derivationIndex: number }): Promise<void>;
  /** Returns false when the event id was already seen (provider retry). */
  recordWebhook(input: RecordWebhookInput): Promise<boolean>;
  findByTxHash(txHash: string): Promise<PaymentRow | null>;
  /** Velocity/turnover inputs for risk scoring, read from the payments table. */
  getWithdrawalRiskStats(userId: string): Promise<WithdrawalRiskStats>;
}

const COLUMNS = `id, user_id AS "userId", direction, method, currency, amount::text AS amount, status,
                 provider, provider_ref AS "providerRef", crypto_address AS "cryptoAddress",
                 tx_hash AS "txHash", confirmations, destination, reviewed_by AS "reviewedBy",
                 first_approver_id AS "firstApproverId", second_approver_id AS "secondApproverId",
                 idempotency_key AS "idempotencyKey", created_at AS "createdAt", updated_at AS "updatedAt"`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: CreatePaymentInput): Promise<PaymentRow> {
    const res = await this.pool.query<PaymentRow>(
      `INSERT INTO payments
         (id, user_id, direction, method, currency, amount, status, provider, provider_ref,
          crypto_address, destination, idempotency_key)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${COLUMNS}`,
      [
        input.id ?? null,
        input.userId,
        input.direction,
        input.method,
        input.currency,
        input.amount,
        input.status,
        input.provider,
        input.providerRef ?? null,
        input.cryptoAddress ?? null,
        input.destination ? JSON.stringify(input.destination) : null,
        input.idempotencyKey ?? null,
      ],
    );
    return res.rows[0]!;
  }

  async findById(id: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE id = $1`, [id]);
    return res.rows[0] ?? null;
  }

  async findByIdempotencyKey(key: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE idempotency_key = $1`, [key]);
    return res.rows[0] ?? null;
  }

  async listByUser(userId: string, limit: number, offset: number): Promise<PaymentRow[]> {
    const res = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return res.rows;
  }

  async listByStatus(status: PaymentStatus, limit: number): Promise<PaymentRow[]> {
    const res = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments WHERE status = $1 ORDER BY created_at ASC LIMIT $2`,
      [status, limit],
    );
    return res.rows;
  }

  async setStatus(
    id: string,
    status: PaymentStatus,
    extra: { txHash?: string; confirmations?: number; providerRef?: string } = {},
  ): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $2,
              tx_hash = COALESCE($3, tx_hash),
              confirmations = COALESCE($4, confirmations),
              provider_ref = COALESCE($5, provider_ref),
              updated_at = now()
        WHERE id = $1
        RETURNING ${COLUMNS}`,
      [id, status, extra.txHash ?? null, extra.confirmations ?? null, extra.providerRef ?? null],
    );
    return res.rows[0] ?? null;
  }

  async setReviewedBy(id: string, adminId: string): Promise<void> {
    await this.pool.query(`UPDATE payments SET reviewed_by = $2, updated_at = now() WHERE id = $1`, [id, adminId]);
  }

  async setFirstApprover(id: string, adminId: string): Promise<void> {
    await this.pool.query(`UPDATE payments SET first_approver_id = $2, updated_at = now() WHERE id = $1`, [id, adminId]);
  }

  async setSecondApprover(id: string, adminId: string): Promise<void> {
    await this.pool.query(`UPDATE payments SET second_approver_id = $2, updated_at = now() WHERE id = $1`, [id, adminId]);
  }

  async countAddressForUser(userId: string, coin: string, network: string): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM crypto_addresses WHERE user_id = $1 AND coin = $2 AND network = $3`,
      [userId, coin, network],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async addAddress(input: { userId: string; coin: string; network: string; address: string; derivationIndex: number }): Promise<void> {
    await this.pool.query(
      `INSERT INTO crypto_addresses (user_id, coin, network, address, derivation_index)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.userId, input.coin, input.network, input.address, input.derivationIndex],
    );
  }

  async allocateAddress(
    input: { userId: string; coin: string; network: string },
    derive: (index: number) => string,
  ): Promise<{ index: number; address: string }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // hashtext of the key gives a stable lock id scoped to this database, and
      // xact scope means it releases even if the caller dies mid-transaction
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${input.userId}|${input.coin}|${input.network}`,
      ]);
      const counted = await client.query<{ n: string }>(
        `SELECT COALESCE(MAX(derivation_index), -1) + 1 AS n
           FROM crypto_addresses WHERE user_id = $1 AND coin = $2 AND network = $3`,
        [input.userId, input.coin, input.network],
      );
      // MAX + 1 rather than COUNT: a row deleted from the middle would make
      // COUNT hand back an index still in use, deriving an address that already
      // exists
      const index = Number(counted.rows[0]?.n ?? 0);
      const address = derive(index);
      await client.query(
        `INSERT INTO crypto_addresses (user_id, coin, network, address, derivation_index)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.userId, input.coin, input.network, address, index],
      );
      await client.query("COMMIT");
      return { index, address };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordWebhook(input: RecordWebhookInput): Promise<boolean> {
    // UNIQUE(event_id): a provider retry returns false and is skipped
    const res = await this.pool.query(
      `INSERT INTO webhook_events (provider, event_id, payload) VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id`,
      [input.provider, input.eventId, JSON.stringify(input.payload)],
    );
    return res.rowCount === 1;
  }

  async findByTxHash(txHash: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE tx_hash = $1`, [txHash]);
    return res.rows[0] ?? null;
  }

  async getWithdrawalRiskStats(userId: string): Promise<WithdrawalRiskStats> {
    // One scoped aggregate: FILTER keeps the 24h withdrawal window and the 30d
    // deposit window independent, so an old deposit still counts as turnover
    // basis for a fresh withdrawal. Failed/rejected withdrawals never count.
    const res = await this.pool.query<WithdrawalRiskStats>(
      `SELECT
         (COUNT(*) FILTER (
            WHERE direction = 'withdrawal' AND status = ANY($2::text[])
              AND created_at >= now() - interval '24 hours'
         ))::int AS "withdrawalsLast24h",
         (COALESCE(SUM(amount) FILTER (
            WHERE direction = 'withdrawal' AND status = ANY($2::text[])
              AND created_at >= now() - interval '24 hours'
         ), 0))::text AS "withdrawnLast24h",
         (COALESCE(SUM(amount) FILTER (
            WHERE direction = 'deposit' AND status = ANY($3::text[])
              AND created_at >= now() - interval '30 days'
         ), 0))::text AS "depositedLast30d"
       FROM payments WHERE user_id = $1`,
      [userId, [...RISK_WITHDRAWAL_STATUSES], [...RISK_DEPOSIT_STATUSES]],
    );
    const row = res.rows[0]!;
    return {
      withdrawalsLast24h: Number(row.withdrawalsLast24h),
      withdrawnLast24h: row.withdrawnLast24h,
      depositedLast30d: row.depositedLast30d,
    };
  }
}
