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
  setStatus(id: string, status: PaymentStatus, extra?: { txHash?: string; confirmations?: number; providerRef?: string }): Promise<PaymentRow | null>;
  setReviewedBy(id: string, adminId: string): Promise<void>;
  countAddressForUser(userId: string, coin: string, network: string): Promise<number>;
  addAddress(input: { userId: string; coin: string; network: string; address: string; derivationIndex: number }): Promise<void>;
  /** Returns false when the event id was already seen (provider retry). */
  recordWebhook(input: RecordWebhookInput): Promise<boolean>;
  findByTxHash(txHash: string): Promise<PaymentRow | null>;
}

const COLUMNS = `id, user_id AS "userId", direction, method, currency, amount::text AS amount, status,
                 provider, provider_ref AS "providerRef", crypto_address AS "cryptoAddress",
                 tx_hash AS "txHash", confirmations, destination, reviewed_by AS "reviewedBy",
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
