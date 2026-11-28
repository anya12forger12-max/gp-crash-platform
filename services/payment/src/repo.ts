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

export interface PaymentRepository {
  create(input: CreatePaymentInput): Promise<PaymentRow>;
  findById(id: string): Promise<PaymentRow | null>;
  findByIdempotencyKey(key: string): Promise<PaymentRow | null>;
  listByUser(userId: string, limit: number, offset: number): Promise<PaymentRow[]>;
  listByStatus(status: PaymentStatus, limit: number): Promise<PaymentRow[]>;
  /** Count and sum of the player's non-failed withdrawals since `since`. */
  withdrawalStats(userId: string, since: string): Promise<{ count: number; total: string }>;
  /** Sum of confirmed deposits since `since`. */
  depositedSince(userId: string, since: string): Promise<string>;
  /**
   * Set the payment's state. For a crypto deposit `amount` is the provider-confirmed
   * figure (the create request has no amount), so it is written here and read back
   * by `depositedSince` and by the confirmation event.
   */
  setStatus(
    id: string,
    status: PaymentStatus,
    extra?: { txHash?: string; confirmations?: number; providerRef?: string; amount?: string },
  ): Promise<PaymentRow | null>;
  setReviewedBy(id: string, adminId: string): Promise<void>;
  setFirstApprover(id: string, adminId: string): Promise<void>;
  setSecondApprover(id: string, adminId: string): Promise<void>;
  /**
   * Atomic dual-control claims. Each returns the updated row only when this
   * caller won the transition; null means another request got there first.
   */
  claimFirstApproval(id: string, adminId: string): Promise<PaymentRow | null>;
  claimSecondApproval(id: string, adminId: string): Promise<PaymentRow | null>;
  releaseSecondApproval(id: string, adminId: string): Promise<void>;
  claimRejection(id: string, adminId: string | null): Promise<PaymentRow | null>;
  finalizeApproval(id: string, adminId: string): Promise<PaymentRow | null>;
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

  async withdrawalStats(userId: string, since: string): Promise<{ count: number; total: string }> {
    const res = await this.pool.query<{ count: number; total: string }>(
      `SELECT count(*)::int AS count, COALESCE(SUM(amount), 0)::text AS total
         FROM payments
        WHERE user_id = $1
          AND direction = 'withdrawal'
          AND created_at >= $2::timestamptz
          AND status NOT IN ('rejected', 'failed')`,
      [userId, since],
    );
    return { count: Number(res.rows[0]?.count ?? 0), total: res.rows[0]?.total ?? "0" };
  }

  async depositedSince(userId: string, since: string): Promise<string> {
    const res = await this.pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS total
         FROM payments
        WHERE user_id = $1
          AND direction = 'deposit'
          AND status = 'confirmed'
          AND created_at >= $2::timestamptz`,
      [userId, since],
    );
    return res.rows[0]?.total ?? "0";
  }

  async setStatus(
    id: string,
    status: PaymentStatus,
    extra: { txHash?: string; confirmations?: number; providerRef?: string; amount?: string } = {},
  ): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $2,
              tx_hash = COALESCE($3, tx_hash),
              confirmations = COALESCE($4, confirmations),
              provider_ref = COALESCE($5, provider_ref),
              amount = COALESCE($6, amount),
              updated_at = now()
        WHERE id = $1
        RETURNING ${COLUMNS}`,
      [id, status, extra.txHash ?? null, extra.confirmations ?? null, extra.providerRef ?? null, extra.amount ?? null],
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

  async claimFirstApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET first_approver_id = $2,
              reviewed_by = COALESCE(reviewed_by, $2),
              status = 'awaiting_second_approval',
              updated_at = now()
        WHERE id = $1
          AND status = 'awaiting_approval'
          AND first_approver_id IS NULL
        RETURNING ${COLUMNS}`,
      [id, adminId],
    );
    return res.rows[0] ?? null;
  }

  async claimSecondApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET second_approver_id = $2, updated_at = now()
        WHERE id = $1
          AND status = 'awaiting_second_approval'
          AND first_approver_id IS NOT NULL
          AND first_approver_id <> $2
          AND second_approver_id IS NULL
        RETURNING ${COLUMNS}`,
      [id, adminId],
    );
    return res.rows[0] ?? null;
  }

  async releaseSecondApproval(id: string, adminId: string): Promise<void> {
    await this.pool.query(
      `UPDATE payments
          SET second_approver_id = NULL, updated_at = now()
        WHERE id = $1
          AND status = 'awaiting_second_approval'
          AND second_approver_id = $2`,
      [id, adminId],
    );
  }

  async claimRejection(id: string, adminId: string | null): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = 'rejected',
              reviewed_by = COALESCE($2, reviewed_by),
              updated_at = now()
        WHERE id = $1
          AND status IN ('awaiting_approval', 'awaiting_second_approval')
          -- A claimed second approval owns the withdrawal while it is being debited.
          -- Rejecting here would overwrite that claim, so finalizeApproval would
          -- later find no row to approve after the debit had already succeeded.
          AND second_approver_id IS NULL
        RETURNING ${COLUMNS}`,
      [id, adminId],
    );
    return res.rows[0] ?? null;
  }

  async finalizeApproval(id: string, adminId: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = 'approved', updated_at = now()
        WHERE id = $1
          AND status = 'awaiting_second_approval'
          AND second_approver_id = $2
        RETURNING ${COLUMNS}`,
      [id, adminId],
    );
    return res.rows[0] ?? null;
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
}
