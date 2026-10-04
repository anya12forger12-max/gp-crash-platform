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
  /**
   * Persist a tier change and append a vip_tier_history row, atomically.
   * Returns null when the stored tier already matches, so an upgrade is recorded
   * once rather than on every wager.
   */
  applyTierChange(input: { userId: string; toTierId: number; totalWagered: string }): Promise<TierChange | null>;
  /** Newest-first tier history for an account. */
  listTierHistory(userId: string, limit?: number): Promise<TierChange[]>;
  /** How many claims this user has made; see the implementation for why the key needs it. */
  countClaims(userId: string): Promise<number>;
  createClaim(input: { userId: string; amount: string; loyaltyCoins: string; walletIdempotencyKey: string }): Promise<RakebackClaim | null>;
}

export interface TierChange {
  userId: string;
  fromTierId: number | null;
  toTierId: number;
  totalWagered: string;
  changedAt: string;
}

const TIER_COLUMNS = `id, name, level, min_wager::text AS "minWager",
                      rakeback_percent::text AS "rakebackPercent",
                      loyalty_coin_rate::text AS "loyaltyCoinRate"`;
const HISTORY_COLUMNS = `user_id AS "userId", from_tier_id AS "fromTierId",
                         to_tier_id AS "toTierId", total_wagered::text AS "totalWagered",
                         changed_at AS "changedAt"`;
const PROGRESS_COLUMNS = `user_id AS "userId", tier_id AS "tierId",
                          total_wagered::text AS "totalWagered",
                          rakeback_accrued::text AS "rakebackAccrued",
                          loyalty_coins::text AS "loyaltyCoins"`;

export class VipRowMissingError extends Error {
  constructor(public readonly userId: string, public readonly operation: string) {
    super(
      `vip: ${operation} found no vip_progress row for ${userId}; ` +
        "call ensureProgress first (the activity handler does this before accumulating)",
    );
    this.name = "VipRowMissingError";
  }
}

export class PgVipRepository implements VipRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * `UPDATE ... RETURNING` yields no row when the account has no progress row, so
   * `rows[0]!` was a lie that surfaced later as an undefined-property
   * TypeError. Fail here instead, naming the operation that was out of order.
   */
  private static expect<T>(rows: T[], userId: string, operation: string): T {
    if (rows.length === 0) throw new VipRowMissingError(userId, operation);
    return rows[0]!;
  }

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
    return PgVipRepository.expect(res.rows, userId, "ensureProgress");
  }

  async addWagered(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET total_wagered = total_wagered + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return PgVipRepository.expect(res.rows, userId, "addWagered");
  }

  async addRakeback(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET rakeback_accrued = rakeback_accrued + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return PgVipRepository.expect(res.rows, userId, "addRakeback");
  }

  async setRakebackAccrued(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET rakeback_accrued = $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return PgVipRepository.expect(res.rows, userId, "setRakebackAccrued");
  }

  async addLoyaltyCoins(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress SET loyalty_coins = loyalty_coins + $2::numeric, updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return PgVipRepository.expect(res.rows, userId, "addLoyaltyCoins");
  }

  /**
   * How many claims this user has already made.
   *
   * The claim's wallet idempotency key has to differ for each *genuinely new* claim
   * while still being identical for a *retry of the same one*. Deriving it from the
   * accrued balance did the second but not the first: a player who claimed 5.00,
   * accrued another 5.00 and claimed again presented a key the wallet had already
   * seen, so the wallet replayed and moved no money. The route then cleared the
   * accrual and answered 200 -- the player was told they had been paid for money that
   * never arrived.
   *
   * A per-claim sequence gives both properties: a retry before the first claim row
   * exists still computes the same number, while the next real claim does not.
   */
  async countClaims(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM rakeback_claims WHERE user_id = $1",
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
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

  async applyTierChange(input: {
    userId: string;
    toTierId: number;
    totalWagered: string;
  }): Promise<TierChange | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // lock the row so two concurrent wagers cannot both record the upgrade
      const current = await client.query<{ tierId: number }>(
        "SELECT tier_id AS \"tierId\" FROM vip_progress WHERE user_id = $1 FOR UPDATE",
        [input.userId],
      );
      const fromTierId = current.rows[0]?.tierId ?? null;
      if (fromTierId === input.toTierId) {
        await client.query("COMMIT");
        return null;
      }
      await client.query(
        "UPDATE vip_progress SET tier_id = $2, total_wagered = $3, updated_at = now() WHERE user_id = $1",
        [input.userId, input.toTierId, input.totalWagered],
      );
      const history = await client.query<TierChange>(
        `INSERT INTO vip_tier_history (user_id, from_tier_id, to_tier_id, total_wagered)
         VALUES ($1, $2, $3, $4::numeric)
         RETURNING ${HISTORY_COLUMNS}`,
        [input.userId, fromTierId, input.toTierId, input.totalWagered],
      );
      await client.query("COMMIT");
      return history.rows[0]!;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listTierHistory(userId: string, limit = 20): Promise<TierChange[]> {
    const res = await this.pool.query<TierChange>(
      `SELECT ${HISTORY_COLUMNS} FROM vip_tier_history WHERE user_id = $1
       ORDER BY changed_at DESC, id DESC LIMIT $2`,
      [userId, limit],
    );
    return res.rows;
  }
}
