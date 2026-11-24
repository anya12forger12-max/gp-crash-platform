import type { Pool } from "pg";
import { currentTier, type ProgressRow, type TierRow } from "./vip.js";

export interface RakebackClaim {
  id: string;
  userId: string;
  amount: string;
  loyaltyCoins: string;
  walletIdempotencyKey: string;
  /** "pending" until the wallet credit is confirmed, then "credited". */
  status: "pending" | "credited";
  createdAt: string;
}

export interface VipRepository {
  listTiers(): Promise<TierRow[]>;
  getProgress(userId: string): Promise<ProgressRow | null>;
  /** Inserts the account on its lowest tier if it has no row yet. */
  ensureProgress(userId: string, baseTierId: number): Promise<ProgressRow>;
  addWagered(userId: string, amount: string): Promise<ProgressRow>;
  addRakeback(userId: string, amount: string): Promise<ProgressRow>;
  /**
   * Subtract an amount from rakeback_accrued, clamped at zero.
   *
   * Replaces setRakebackAccrued(userId, "0"): a concurrent activity report can
   * add more accrual between the claim's initial read and its settle, so wiping
   * to zero would silently discard those extra coins. GREATEST keeps the residual
   * claimable.
   */
  subtractRakebackAccrued(userId: string, amount: string): Promise<ProgressRow>;
  addLoyaltyCoins(userId: string, amount: string): Promise<ProgressRow>;
  /**
   * Evaluate the target tier from the *locked* progress row and append a
   * vip_tier_history row if it differs. Returns null when the stored tier
   * already matches, so an upgrade is recorded once rather than on every wager.
   *
   * total_wagered is never written here: accrual is its only writer. A caller's
   * snapshot can be stale by the time the row lock is acquired, and writing it
   * back would erase wagering that landed in between.
   */
  applyTierChange(input: { userId: string; tiers: TierRow[] }): Promise<TierChange | null>;
  /** Newest-first tier history for an account. */
  listTierHistory(userId: string, limit?: number): Promise<TierChange[]>;
  /** How many claims this user has made; see the implementation for why the key needs it. */
  countClaims(userId: string): Promise<number>;
  /**
   * Insert a claim row with status='pending'.
   *
   * Returns null when (a) a row with the same wallet_idempotency_key already
   * exists (retry of a settled claim) or (b) a pending row already exists for
   * this user (the one-pending-per-user invariant, enforced by a partial unique
   * index). Either way the caller must not credit the wallet.
   */
  createClaim(input: { userId: string; amount: string; loyaltyCoins: string; walletIdempotencyKey: string }): Promise<RakebackClaim | null>;
  /** The user's open claim, if one exists. Used to settle an ambiguous retry. */
  findPendingClaim(userId: string): Promise<RakebackClaim | null>;
  /** Flip a pending claim to credited. Idempotent on an already-credited row. */
  markClaimCredited(id: string): Promise<void>;
  /**
   * Consume a settled bet exactly once and accrue wagering + rakeback in the
   * same transaction. Returns false for a betId already processed, so an
   * at-least-once event replay cannot mint rakeback a second time.
   */
  applyBetEvent(input: {
    betId: string;
    userId: string;
    amount: string;
    rakeback: string;
    baseTierId: number;
  }): Promise<boolean>;
  /**
   * Settle a paid claim: flip it to credited, consume its accrual and award
   * loyalty coins in one transaction. The wallet move has already committed;
   * splitting these writes allowed a crash between them to leave the accrual
   * claimable and pay it again with a fresh key.
   */
  settleClaim(input: { claimId: string; userId: string; amount: string; loyaltyCoins: string }): Promise<void>;
}

export class VipClaimConflictError extends Error {
  constructor(claimId: string) {
    super(`vip: claim ${claimId} is not pending; refusing to settle it twice`);
    this.name = "VipClaimConflictError";
  }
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

  async subtractRakebackAccrued(userId: string, amount: string): Promise<ProgressRow> {
    const res = await this.pool.query<ProgressRow>(
      `UPDATE vip_progress
          SET rakeback_accrued = GREATEST(rakeback_accrued - $2::numeric, 0), updated_at = now()
        WHERE user_id = $1 RETURNING ${PROGRESS_COLUMNS}`,
      [userId, amount],
    );
    return PgVipRepository.expect(res.rows, userId, "subtractRakebackAccrued");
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
   * Retained for diagnostics and historical key compatibility; the claim route
   * no longer derives a fresh key from this count (that was the V1 double-pay
   * defect — a retry after an ambiguous credit rotated the key and the wallet
   * credited again). Keys are now minted once per pending claim and reused on
   * settle.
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
    // Bare ON CONFLICT DO NOTHING (no conflict target) covers BOTH unique
    // violations: (a) UNIQUE(wallet_idempotency_key) — a retry of a claim whose
    // row already exists — and (b) the partial unique index
    // rakeback_claims_one_pending_idx ON (user_id) WHERE status='pending' — a
    // staggered concurrent request that minted a *different* key but must not
    // create a second pending claim for the same accrual (V2). Returning no row
    // means "someone else owns this; do not credit".
    const res = await this.pool.query<RakebackClaim>(
      `INSERT INTO rakeback_claims (user_id, amount, loyalty_coins, wallet_idempotency_key, status)
       VALUES ($1, $2, $3, $4, 'pending')
       ON CONFLICT DO NOTHING
       RETURNING id, user_id AS "userId", amount::text AS amount,
                 loyalty_coins::text AS "loyaltyCoins",
                 wallet_idempotency_key AS "walletIdempotencyKey", status, created_at AS "createdAt"`,
      [input.userId, input.amount, input.loyaltyCoins, input.walletIdempotencyKey],
    );
    return res.rows[0] ?? null;
  }

  async findPendingClaim(userId: string): Promise<RakebackClaim | null> {
    const res = await this.pool.query<RakebackClaim>(
      `SELECT id, user_id AS "userId", amount::text AS amount,
              loyalty_coins::text AS "loyaltyCoins",
              wallet_idempotency_key AS "walletIdempotencyKey", status, created_at AS "createdAt"
         FROM rakeback_claims
        WHERE user_id = $1 AND status = 'pending'
        ORDER BY created_at ASC
        LIMIT 1`,
      [userId],
    );
    return res.rows[0] ?? null;
  }

  async markClaimCredited(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE rakeback_claims SET status = 'credited' WHERE id = $1 AND status = 'pending'`,
      [id],
    );
  }

  async applyBetEvent(input: {
    betId: string; userId: string; amount: string; rakeback: string; baseTierId: number;
  }): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const seen = await client.query(
        `INSERT INTO vip_bet_events (bet_id, user_id, amount)
         VALUES ($1, $2, $3::numeric)
         ON CONFLICT (bet_id) DO NOTHING`,
        [input.betId, input.userId, input.amount],
      );
      if ((seen.rowCount ?? 0) === 0) {
        await client.query("COMMIT");
        return false;
      }
      await client.query(
        `INSERT INTO vip_progress (user_id, tier_id) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id`,
        [input.userId, input.baseTierId],
      );
      await client.query(
        `UPDATE vip_progress
            SET total_wagered = total_wagered + $2::numeric,
                rakeback_accrued = rakeback_accrued + $3::numeric,
                updated_at = now()
          WHERE user_id = $1`,
        [input.userId, input.amount, input.rakeback],
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async settleClaim(input: {
    claimId: string; userId: string; amount: string; loyaltyCoins: string;
  }): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query(
        `UPDATE rakeback_claims SET status = 'credited'
          WHERE id = $1 AND status = 'pending'`,
        [input.claimId],
      );
      if ((claimed.rowCount ?? 0) === 0) throw new VipClaimConflictError(input.claimId);
      await client.query(
        `UPDATE vip_progress
            SET rakeback_accrued = GREATEST(rakeback_accrued - $2::numeric, 0),
                loyalty_coins = loyalty_coins + $3::numeric,
                updated_at = now()
          WHERE user_id = $1`,
        [input.userId, input.amount, input.loyaltyCoins],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async applyTierChange(input: { userId: string; tiers: TierRow[] }): Promise<TierChange | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Lock the row first, then choose the tier from the value actually under
      // the lock. Computing from a pre-lock snapshot let concurrent accrual be
      // overwritten by the stale total_wagered the caller passed in.
      const current = await client.query<ProgressRow>(
        `SELECT ${PROGRESS_COLUMNS} FROM vip_progress WHERE user_id = $1 FOR UPDATE`,
        [input.userId],
      );
      const progress = PgVipRepository.expect(current.rows, input.userId, "applyTierChange");
      const target = currentTier(input.tiers, progress.totalWagered);
      if (target.id === progress.tierId) {
        await client.query("COMMIT");
        return null;
      }
      // Only the tier pointer belongs to this method. addWagered / applyBetEvent
      // own total_wagered and are the sole writers of that column.
      await client.query(
        "UPDATE vip_progress SET tier_id = $2, updated_at = now() WHERE user_id = $1",
        [input.userId, target.id],
      );
      const history = await client.query<TierChange>(
        `INSERT INTO vip_tier_history (user_id, from_tier_id, to_tier_id, total_wagered)
         VALUES ($1, $2, $3, $4::numeric)
         RETURNING ${HISTORY_COLUMNS}`,
        [input.userId, progress.tierId, target.id, progress.totalWagered],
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
