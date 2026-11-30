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
  /** SHA-256 of the canonical request payload; null on legacy rows. */
  idempotencyFingerprint: string | null;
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
  idempotencyFingerprint?: string | null;
}

/**
 * Durable reversal work for a withdrawal whose provider payout failed.
 *
 * `pending` means Wallet has not confirmed the credit yet. The payment stays in
 * a retryable status until `completeReversal` moves it to `failed`.
 */
export interface ReversalJob {
  id: string;
  paymentId: string;
  userId: string;
  amount: string;
  idempotencyKey: string;
  status: "pending" | "done";
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
}

export interface EnqueueReversalInput {
  paymentId: string;
  userId: string;
  amount: string;
  idempotencyKey: string;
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
  listByStatuses(statuses: PaymentStatus[], limit: number): Promise<PaymentRow[]>;
  setStatus(id: string, status: PaymentStatus, extra?: { txHash?: string; confirmations?: number; providerRef?: string }): Promise<PaymentRow | null>;
  /**
   * Advance a deposit using only provider-confirmed values.
   *
   * The `WHERE` clause is the guard: a stale low-confirmation event cannot
   * regress a confirmed deposit, and a second event cannot move it backwards.
   * `confirmations` is monotone via GREATEST, and the amount/provider reference
   * are overwritten with the provider's figures only while the deposit is open.
   */
  advanceDeposit(
    id: string,
    input: { status: PaymentStatus; amount?: string; txHash?: string; confirmations?: number; providerRef?: string },
  ): Promise<PaymentRow | null>;
  /**
   * Atomically claim a withdrawal for a review stage. Returns null when another
   * request already moved it on, which is how two concurrent approvers are kept
   * from both passing the dual-control gate.
   */
  claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    approver: "first" | "second",
  ): Promise<PaymentRow | null>;
  /** Undo a review claim when the money movement never started. */
  releaseWithdrawalClaim(id: string, status: PaymentStatus, approver: "first" | "second"): Promise<void>;
  /**
   * Reject a withdrawal only while it is still in the exact review state the
   * caller observed. Without the state guard, an interleaved approval could
   * claim the row and a stale reject would then flip an in-flight payout to
   * `rejected` (or leave a rejected row carrying an approver claim).
   */
  rejectWithdrawal(id: string, expected: PaymentStatus, adminId: string): Promise<PaymentRow | null>;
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
  /**
   * Record (or re-open) a provider event.
   *
   * Returns false only when the event was already *processed*. An event that
   * was recorded but whose credit failed stays retryable, so a provider
   * redelivery gets another chance instead of being skipped forever.
   */
  recordWebhook(input: RecordWebhookInput): Promise<boolean>;
  /** Mark an event done only once the money movement it describes succeeded. */
  markWebhookProcessed(eventId: string): Promise<void>;
  findByTxHash(txHash: string): Promise<PaymentRow | null>;
  findByProviderRef(providerRef: string): Promise<PaymentRow | null>;
  /**
   * Durable reversal work. The unique `idempotency_key` makes a repeated
   * enqueue (e.g. a retried approval) return the original job instead of
   * creating a second credit.
   */
  enqueueReversal(input: EnqueueReversalInput): Promise<ReversalJob>;
  /**
   * Atomically lease due reversal jobs so multiple workers (or concurrent
   * requests) cannot attempt the same one at once. A crash after the lease
   * leaves the job due again once the lease expires.
   */
  claimDueReversals(limit: number): Promise<ReversalJob[]>;
  /** Mark the job done and only then terminalise the payment as `failed`. */
  completeReversal(id: string): Promise<string | null>;
  /** Keep the job retryable, recording why the last attempt did not confirm. */
  recordReversalFailure(id: string, error: string): Promise<void>;
  /**
   * Velocity/turnover inputs for risk scoring, read from the payments table.
   * Scoped to one currency: an INR deposit is not turnover cover for a USDT withdrawal.
   */
  getWithdrawalRiskStats(userId: string, currency: string): Promise<WithdrawalRiskStats>;
}

const COLUMNS = `id, user_id AS "userId", direction, method, currency, amount::text AS amount, status,
                 provider, provider_ref AS "providerRef", crypto_address AS "cryptoAddress",
                 tx_hash AS "txHash", confirmations, destination, reviewed_by AS "reviewedBy",
                 first_approver_id AS "firstApproverId", second_approver_id AS "secondApproverId",
                 idempotency_key AS "idempotencyKey", idempotency_fingerprint AS "idempotencyFingerprint",
                 created_at AS "createdAt", updated_at AS "updatedAt"`;

const REVERSAL_COLUMNS = `id, payment_id AS "paymentId", user_id AS "userId", amount::text AS amount,
                          idempotency_key AS "idempotencyKey", status, attempts,
                          next_attempt_at::text AS "nextAttemptAt", last_error AS "lastError",
                          created_at::text AS "createdAt"`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: CreatePaymentInput): Promise<PaymentRow> {
    // A bare check-then-insert let two concurrent replays both pass the lookup;
    // the loser got a unique-violation 500 instead of its original payment. Let
    // the unique index decide the winner and return the committed row to both.
    const res = await this.pool.query<PaymentRow>(
      `INSERT INTO payments
         (id, user_id, direction, method, currency, amount, status, provider, provider_ref,
          crypto_address, destination, idempotency_key, idempotency_fingerprint)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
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
        input.idempotencyFingerprint ?? null,
      ],
    );
    if (res.rows[0]) return res.rows[0]!;
    // No row means a unique index won the race: either the idempotency key or
    // (when a caller supplies one) the payment id. Return the committed payment
    // rather than throwing, so a replay is indistinguishable from a sequential
    // retry.
    if (input.idempotencyKey) {
      const byKey = await this.findByIdempotencyKey(input.idempotencyKey);
      if (byKey) return byKey;
    }
    if (input.id) {
      const byId = await this.findById(input.id);
      if (byId) return byId;
    }
    throw new Error("payment insert conflicted but no committed row was found");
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
    return this.listByStatuses([status], limit);
  }

  async listByStatuses(statuses: PaymentStatus[], limit: number): Promise<PaymentRow[]> {
    if (statuses.length === 0) return [];
    const res = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments
        WHERE direction = 'withdrawal' AND status = ANY($1::text[])
        ORDER BY created_at ASC LIMIT $2`,
      [statuses, limit],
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

  async advanceDeposit(
    id: string,
    input: { status: PaymentStatus; amount?: string; txHash?: string; confirmations?: number; providerRef?: string },
  ): Promise<PaymentRow | null> {
    // GREATEST keeps the recorded depth monotone even if two provider events
    // arrive out of order. The WHERE clause refuses to touch a terminal deposit
    // or an event that is older than what we already recorded.
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $2,
              amount = COALESCE($3::numeric, amount),
              tx_hash = COALESCE($4, tx_hash),
              confirmations = GREATEST(confirmations, COALESCE($5::int, confirmations)),
              provider_ref = COALESCE($6, provider_ref),
              updated_at = now()
        WHERE id = $1
          AND direction = 'deposit'
          AND status <> ALL(ARRAY['confirmed', 'completed', 'failed', 'rejected']::text[])
          AND ($5::int IS NULL OR confirmations <= $5::int)
        RETURNING ${COLUMNS}`,
      [id, input.status, input.amount ?? null, input.txHash ?? null, input.confirmations ?? null, input.providerRef ?? null],
    );
    return res.rows[0] ?? null;
  }

  async claimWithdrawalReview(
    id: string,
    expected: PaymentStatus,
    next: PaymentStatus,
    adminId: string,
    approver: "first" | "second",
  ): Promise<PaymentRow | null> {
    const approverColumn = approver === "first" ? "first_approver_id" : "second_approver_id";
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = $3,
              ${approverColumn} = $4,
              reviewed_by = COALESCE(reviewed_by, $4),
              updated_at = now()
        WHERE id = $1 AND direction = 'withdrawal' AND status = $2
        RETURNING ${COLUMNS}`,
      [id, expected, next, adminId],
    );
    return res.rows[0] ?? null;
  }

  async releaseWithdrawalClaim(id: string, status: PaymentStatus, approver: "first" | "second"): Promise<void> {
    const approverColumn = approver === "first" ? "first_approver_id" : "second_approver_id";
    await this.pool.query(
      `UPDATE payments SET status = $2, ${approverColumn} = NULL, updated_at = now() WHERE id = $1`,
      [id, status],
    );
  }

  async rejectWithdrawal(id: string, expected: PaymentStatus, adminId: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(
      `UPDATE payments
          SET status = 'rejected',
              reviewed_by = $3,
              provider_ref = 'rejected',
              updated_at = now()
        WHERE id = $1 AND direction = 'withdrawal' AND status = $2
        RETURNING ${COLUMNS}`,
      [id, expected, adminId],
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
    // An event is consumed only after its credit succeeds. A crash or wallet
    // blip leaves processed=false, so the provider's redelivery re-opens the
    // same row rather than being deduped into oblivion.
    const res = await this.pool.query(
      `INSERT INTO webhook_events (provider, event_id, payload) VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO UPDATE SET payload = EXCLUDED.payload
       WHERE webhook_events.processed = false
       RETURNING id`,
      [input.provider, input.eventId, JSON.stringify(input.payload)],
    );
    return res.rowCount === 1;
  }

  async markWebhookProcessed(eventId: string): Promise<void> {
    await this.pool.query(`UPDATE webhook_events SET processed = true WHERE event_id = $1`, [eventId]);
  }

  async findByTxHash(txHash: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE tx_hash = $1`, [txHash]);
    return res.rows[0] ?? null;
  }

  async findByProviderRef(providerRef: string): Promise<PaymentRow | null> {
    const res = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE provider_ref = $1`, [providerRef]);
    return res.rows[0] ?? null;
  }

  async enqueueReversal(input: EnqueueReversalInput): Promise<ReversalJob> {
    // The wallet idempotency key is unique, so a retry of the same failed
    // payout finds the original work item instead of creating a second credit.
    const inserted = await this.pool.query<ReversalJob>(
      `INSERT INTO withdrawal_reversal_outbox (payment_id, user_id, amount, idempotency_key)
       VALUES ($1, $2, $3::numeric, $4)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING ${REVERSAL_COLUMNS}`,
      [input.paymentId, input.userId, input.amount, input.idempotencyKey],
    );
    if (inserted.rows[0]) return inserted.rows[0]!;
    const existing = await this.pool.query<ReversalJob>(
      `SELECT ${REVERSAL_COLUMNS} FROM withdrawal_reversal_outbox WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    const job = existing.rows[0];
    if (!job) throw new Error("reversal insert conflicted but no committed job was found");
    return job;
  }

  async claimDueReversals(limit: number): Promise<ReversalJob[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const due = await client.query<ReversalJob>(
        `SELECT ${REVERSAL_COLUMNS}
           FROM withdrawal_reversal_outbox
          WHERE status = 'pending' AND next_attempt_at <= now()
          ORDER BY created_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [limit],
      );
      if (due.rows.length > 0) {
        // The lease is released by a crash too: the job becomes due again
        // after 30 seconds, and the same idempotency key is replayed.
        await client.query(
          `UPDATE withdrawal_reversal_outbox
              SET attempts = attempts + 1,
                  next_attempt_at = now() + interval '30 seconds',
                  updated_at = now()
            WHERE id = ANY($1::uuid[]) AND status = 'pending'`,
          [due.rows.map((job) => job.id)],
        );
      }
      await client.query("COMMIT");
      return due.rows;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async completeReversal(id: string): Promise<string | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const done = await client.query<{ paymentId: string }>(
        `UPDATE withdrawal_reversal_outbox
            SET status = 'done', updated_at = now()
          WHERE id = $1 AND status = 'pending'
          RETURNING payment_id AS "paymentId"`,
        [id],
      );
      const paymentId = done.rows[0]?.paymentId ?? null;
      if (paymentId) {
        // Wallet has confirmed the refund -- only now is it safe to record a
        // terminal failure. `pending` is the retryable reversal state written
        // when the payout failed; `approved` covers a crash before that write.
        await client.query(
          `UPDATE payments
              SET status = 'failed', updated_at = now()
            WHERE id = $1 AND direction = 'withdrawal' AND status IN ('pending', 'approved')`,
          [paymentId],
        );
      }
      await client.query("COMMIT");
      return paymentId;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordReversalFailure(id: string, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE withdrawal_reversal_outbox
          SET last_error = $2, updated_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [id, error.slice(0, 512)],
    );
  }

  async getWithdrawalRiskStats(userId: string, currency: string): Promise<WithdrawalRiskStats> {
    // One scoped aggregate: FILTER keeps the 24h withdrawal window and the 30d
    // deposit window independent, so an old deposit still counts as turnover
    // basis for a fresh withdrawal. Failed/rejected withdrawals never count.
    // Currency is part of the scope: an INR deposit is not turnover cover for a
    // USDT withdrawal.
    const res = await this.pool.query<WithdrawalRiskStats>(
      `SELECT
         (COUNT(*) FILTER (
            WHERE direction = 'withdrawal' AND currency = $2 AND status = ANY($3::text[])
              AND created_at >= now() - interval '24 hours'
         ))::int AS "withdrawalsLast24h",
         (COALESCE(SUM(amount) FILTER (
            WHERE direction = 'withdrawal' AND currency = $2 AND status = ANY($3::text[])
              AND created_at >= now() - interval '24 hours'
         ), 0))::text AS "withdrawnLast24h",
         (COALESCE(SUM(amount) FILTER (
            WHERE direction = 'deposit' AND currency = $2 AND status = ANY($4::text[])
              AND created_at >= now() - interval '30 days'
         ), 0))::text AS "depositedLast30d"
       FROM payments WHERE user_id = $1`,
      [userId, currency, [...RISK_WITHDRAWAL_STATUSES], [...RISK_DEPOSIT_STATUSES]],
    );
    const row = res.rows[0]!;
    return {
      withdrawalsLast24h: Number(row.withdrawalsLast24h),
      withdrawnLast24h: row.withdrawnLast24h,
      depositedLast30d: row.depositedLast30d,
    };
  }
}
