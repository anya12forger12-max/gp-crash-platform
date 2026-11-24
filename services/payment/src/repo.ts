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
  /** Compensating delete when an external wallet debit fails. */
  deleteById(id: string): Promise<void>;
  /** Real withdrawal velocity/turnover signals from this service's own history. */
  withdrawalStats(userId: string, since: Date): Promise<{ count: number; total: string }>;
  findById(id: string): Promise<PaymentRow | null>;
  findByIdempotencyKey(key: string): Promise<PaymentRow | null>;
  listByUser(userId: string, limit: number, offset: number): Promise<PaymentRow[]>;
  listByStatus(status: PaymentStatus, limit: number): Promise<PaymentRow[]>;
  setStatus(id: string, status: PaymentStatus, extra?: { txHash?: string; confirmations?: number; providerRef?: string }): Promise<PaymentRow | null>;
  /**
   * Compare-and-set a payment's status. A null return means the row was in a
   * different state, so the caller must not repeat the side effect that was
   * about to be recorded. This is what stops a late webhook from regressing a
   * confirmed deposit and a retried approval from re-deciding a settled one.
   */
  compareAndSetStatus(
    id: string,
    expected: PaymentStatus | PaymentStatus[],
    next: PaymentStatus,
    extra?: { txHash?: string; confirmations?: number; providerRef?: string },
  ): Promise<PaymentRow | null>;
  /**
   * Atomically claim a withdrawal for a review stage. Returns null when another
   * request already moved it on, which is how two concurrent approvers are kept
   * from both passing the dual-control gate. The approver write and the status
   * transition cannot be split by a crash.
   */
  claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    approver: "first" | "second",
  ): Promise<PaymentRow | null>;
  /** Undo a second-approver claim when the debit never started. */
  releaseWithdrawalClaim(id: string, status: PaymentStatus): Promise<void>;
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
    derive: (index: number) => string | Promise<string>,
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
    // UNIQUE(idempotency_key) is the replay fence. ON CONFLICT DO NOTHING
    // rather than an error so a concurrent retry with the same key receives
    // the original row instead of a 500 -- and, crucially, cannot trigger a
    // second wallet debit under a different generated payment id.
    const res = await this.pool.query<PaymentRow>(
      `INSERT INTO payments
         (id, user_id, direction, method, currency, amount, status, provider, provider_ref,
          crypto_address, destination, idempotency_key)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (idempotency_key) DO NOTHING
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
    if (res.rows[0]) return res.rows[0]!;
    // A concurrent request won the race; return the persisted payment so the
    // caller can detect the replay and never debit again.
    if (input.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(input.idempotencyKey);
      if (existing) return existing;
    }
    throw new Error("payment insert did not return a row");
  }

  /** Compensating delete when an external wallet debit fails. */
  async deleteById(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM payments WHERE id = $1`, [id]);
  }

  /** Real withdrawal velocity/turnover signals from this service's own history. */
  async withdrawalStats(userId: string, since: Date): Promise<{ count: number; total: string }> {
    const res = await this.pool.query<{ count: string; total: string }>(
      `SELECT count(*)::text AS count,
              COALESCE(sum(amount), 0)::text AS total
         FROM payments
        WHERE user_id = $1 AND direction = 'withdrawal'
          AND created_at >= $2 AND status <> 'failed'`,
      [userId, since],
    );
    return { count: Number(res.rows[0]?.count ?? 0), total: res.rows[0]?.total ?? "0" };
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
    if (res.rows[0]) return res.rows[0]!;
    // A concurrent request or webhook may have already decided the outcome.
    // Return the committed row if it exists, so the caller can detect replay
    // rather than double-crediting or re-deciding an already-settled payment.
    const existing = await this.findById(id);
    return existing ?? null;
  }

  async compareAndSetStatus(
    id: string,
    expected: PaymentStatus | PaymentStatus[],
    next: PaymentStatus,
    extra: { txHash?: string; confirmations?: number; providerRef?: string } = {},
  ): Promise<PaymentRow | null> {
    const expectedArr = Array.isArray(expected) ? expected : [expected];
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $2,
              tx_hash = COALESCE($4, tx_hash),
              confirmations = COALESCE($5, confirmations),
              provider_ref = COALESCE($6, provider_ref),
              updated_at = now()
        WHERE id = $1 AND status = ANY($3::text[])
        RETURNING ${COLUMNS}`,
      [id, next, expectedArr, extra.txHash ?? null, extra.confirmations ?? null, extra.providerRef ?? null],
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

  /**
   * Atomically claim a withdrawal for a review stage. Returns null when another
   * request already moved it on, which is how two concurrent approvers are kept
   * from both passing the dual-control gate. The approver write and the status
   * transition cannot be split by a crash.
   */
  async claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    _approver: "first" | "second",
  ): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $3,
              reviewed_by = $4,
              updated_at = now()
        WHERE id = $1 AND status = $2
        RETURNING ${COLUMNS}`,
      [id, expected, next, adminId],
    );
    return res.rows[0] ?? null;
  }

  /** Undo a second-approver claim when the debit never started. */
  async releaseWithdrawalClaim(id: string, status: PaymentStatus): Promise<void> {
    await this.pool.query(
      `UPDATE payments SET status = $2, reviewed_by = NULL, updated_at = now() WHERE id = $1 AND reviewed_by IS NOT NULL`,
      [id, status],
    );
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
      const address = await derive(index);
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
