import type { Pool } from "pg";
import type { ProgressRow, TierRow } from "./vip.js";

export interface RakebackClaim {
  id: string;
  userId: string;
  amount: string;
  loyaltyCoins: string;
  walletIdempotencyKey: string;
  createdAt: string;
}

export interface VipRepository {
  listTiers(): Promise<TierRow[]>;
  getProgress(userId: string): Promise<ProgressRow | null>;
  /** Inserts the account on its lowest tier if it has no row yet. */
  ensureProgress(userId: string, baseTierId: number): Promise<ProgressRow>;
  addWagered(userId: string, amount: string): Promise<ProgressRow>;
  addRakeback(userId: string, amount: string): Promise<ProgressRow>;
  setRakebackAccrued(userId: string, amount: string): Promise<ProgressRow>;
  addLoyaltyCoins(userId: string, amount: string): Promise<ProgressRow>;
  createClaim(input: { userId: string; amount: string; loyaltyCoins: string; walletIdempotencyKey: string }): Promise<RakebackClaim | null>;
}

const TIER_COLUMNS = `id, name, level, min_wager::text AS "minWager",
                      rakeback_percent::text AS "rakebackPercent",
                      loyalty_coin_rate::text AS "loyaltyCoinRate"`;
const PROGRESS_COLUMNS = `user_id AS "userId", tier_id AS "tierId",
                          total_wagered::text AS "totalWagered",
                          rakeback_accrued::text AS "rakebackAccrued",
                          loyalty_coins::text AS "loyaltyCoins"`;

export class PgVipRepository implements VipRepository {
  constructor(private readonly pool: Pool) {}

  async listTiers(): Promise<TierRow[]> {
    const res = await this.pool.query<TierRow>(`SELECT ${TIER_COLUMNS} FROM vip_tiers ORDER BY level ASC`);
    return res.rows;
  }

  async getProgress(userId: string): Promise<ProgressRow | null> {
    const res = await this.pool.query<ProgressRow>(
      `SELECT ${PROGRESS_COLUMNS} FROM vip_progress WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async ensureProgress(userId: string, baseTierId: number): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `INSERT INTO vip_progress (user_id, tier_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING ${PROGRESS_COLUMNS}`,
      [userId, baseTierId],
    );
    return res.rows[0]!;
  }

  async addWagered(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET total_wagered = total_wagered + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return res.rows[0]!;
  }

  async addRakeback(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET rakeback_accrued = rakeback_accrued + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return res.rows[0]!;
  }

  async setRakebackAccrued(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET rakeback_accrued = $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return res.rows[0]!;
  }

  async addLoyaltyCoins(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET loyalty_coins = loyalty_coins + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return res.rows[0]!;
  }

  async createClaim(input: {
    userId: string;
    amount: string;
    loyaltyCoins: string;
    walletIdempotencyKey: string;
  }): Promise<RakebackClaim | null> {
    // UNIQUE(wallet_idempotency_key) makes a retried claim a no-op
    const res = await this.pool.query<RakebackClaim>(
      `INSERT INTO rakeback_claims (user_id, amount, loyalty_coins, wallet_idempotency_key)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (wallet_idempotency_key) DO NOTHING
       RETURNING id, user_id AS "userId", amount::text AS amount,
                 loyalty_coins::text AS "loyaltyCoins",
                 wallet_idempotency_key AS "walletIdempotencyKey", created_at AS "createdAt"`,
      [input.userId, input.amount, input.loyaltyCoins, input.walletIdempotencyKey],
    );
    return res.rows[0] ?? null;
  }
}
