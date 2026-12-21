import type { Pool } from "pg";
import { randomInt } from "node:crypto";
import { generateCode } from "./referral.js";

export interface ReferralCodeRow {
  userId: string;
  code: string;
  createdAt: string;
}

export interface RelationRow {
  id: string;
  referrerId: string;
  referredId: string;
  tierLevel: number;
  commissionPercent: string;
  createdAt: string;
}

export interface CommissionRow {
  id: string;
  referrerId: string;
  referredId: string;
  betId: string;
  roundId: string;
  tierLevel: number;
  amount: string;
  credited: boolean;
  createdAt: string;
}

export interface InsertCommissionInput {
  referrerId: string;
  referredId: string;
  betId: string;
  roundId: string;
  tierLevel: number;
  amount: string;
}

export interface TierStats {
  tierLevel: number;
  count: number;
  commissionPercent: string;
  earned: string;
}

/**
 * A durable record of the exact commission set handed to the wallet.
 *
 * The idempotency key used to be recomputed from whatever rows were still
 * uncredited. If the wallet credit committed but `markCredited` failed, a new
 * commission could change that set before the retry and mint a new key, paying
 * the old commissions twice. Persisting the attempted rows/key/amount makes a
 * retry replay the same movement regardless of later inserts.
 */
export interface CreditAttempt {
  id: string;
  referrerId: string;
  idempotencyKey: string;
  commissionIds: string[];
  amount: string;
  status: "pending" | "settled";
  createdAt: string;
}

export interface ReferralRepository {
  getOrCreateCode(userId: string): Promise<ReferralCodeRow>;
  findUserByCode(code: string): Promise<string | null>;
  listRelations(referredId: string): Promise<RelationRow[]>;
  insertRelations(rows: Array<Omit<RelationRow, "id" | "createdAt">>): Promise<RelationRow[]>;
  listReferrersOf(referredId: string): Promise<RelationRow[]>;
  listRelationsFor(referrerId: string): Promise<RelationRow[]>;
  tierStatsFor(referrerId: string): Promise<TierStats[]>;
  insertCommission(input: InsertCommissionInput): Promise<CommissionRow | null>;
  listUncredited(limit: number): Promise<CommissionRow[]>;
  /** Re-read a referrer's pending rows *inside* the shared credit lock. */
  listUncreditedForReferrer(referrerId: string, limit: number): Promise<CommissionRow[]>;
  /** The unfinished payout attempt to replay, if one exists. */
  getPendingAttempt(referrerId: string): Promise<CreditAttempt | null>;
  /** Persist the exact rows/key/amount before calling the wallet. Null on conflict. */
  createAttempt(input: {
    referrerId: string;
    idempotencyKey: string;
    commissionIds: string[];
    amount: string;
  }): Promise<CreditAttempt | null>;
  /** Close an attempt after its commission rows are marked credited. */
  markAttemptSettled(id: string): Promise<void>;
  markCredited(ids: string[]): Promise<void>;
  sumUncredited(referrerId: string): Promise<string>;
  listCommissions(referrerId: string, limit: number, offset: number): Promise<CommissionRow[]>;
  countCommissions(referrerId: string): Promise<number>;
  /**
   * Right to erasure: the player's referral code and relations. Commission and
   * credit-attempt rows are financial records and are retained, like the
   * wallet ledger.
   */
  deleteUserData(userId: string): Promise<void>;
}

const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = randomInt(0, 256);
  return b;
};

export class PgReferralRepository implements ReferralRepository {
  constructor(private readonly pool: Pool) {}

  async getOrCreateCode(userId: string): Promise<ReferralCodeRow> {
    // ON CONFLICT DO NOTHING then re-read: two concurrent calls for the same
    // user (e.g. the SPA retrying) must not produce two codes.
    await this.pool.query(
      `INSERT INTO referral_codes (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
      [userId, generateCode(randomBytes)],
    );
    const res = await this.pool.query<ReferralCodeRow>(
      `SELECT user_id AS "userId", code, created_at AS "createdAt" FROM referral_codes WHERE user_id = $1`,
      [userId],
    );
    return res.rows[0]!;
  }

  async findUserByCode(code: string): Promise<string | null> {
    const res = await this.pool.query<{ user_id: string }>(
      `SELECT user_id FROM referral_codes WHERE code = $1`,
      [code],
    );
    return res.rows[0]?.user_id ?? null;
  }

  async listRelations(referredId: string): Promise<RelationRow[]> {
    const res = await this.pool.query<RelationRow>(
      `SELECT id, referrer_id AS "referrerId", referred_id AS "referredId",
              tier_level AS "tierLevel", commission_percent AS "commissionPercent",
              created_at AS "createdAt"
         FROM referral_relations WHERE referred_id = $1 ORDER BY tier_level ASC`,
      [referredId],
    );
    return res.rows;
  }

  async insertRelations(rows: Array<Omit<RelationRow, "id" | "createdAt">>): Promise<RelationRow[]> {
    const out: RelationRow[] = [];
    for (const row of rows) {
      // referred_id is UNIQUE, so a re-registration of an already-referred user
      // conflicts here and is skipped rather than remapping them.
      const res = await this.pool.query<RelationRow>(
        `INSERT INTO referral_relations (referrer_id, referred_id, tier_level, commission_percent)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (referred_id) DO NOTHING
         RETURNING id, referrer_id AS "referrerId", referred_id AS "referredId",
                   tier_level AS "tierLevel", commission_percent AS "commissionPercent",
                   created_at AS "createdAt"`,
        [row.referrerId, row.referredId, row.tierLevel, row.commissionPercent],
      );
      if (res.rows[0]) out.push(res.rows[0]);
    }
    return out;
  }

  async listReferrersOf(referredId: string): Promise<RelationRow[]> {
    return this.listRelations(referredId);
  }

  async listRelationsFor(referrerId: string): Promise<RelationRow[]> {
    const res = await this.pool.query<RelationRow>(
      `SELECT id, referrer_id AS "referrerId", referred_id AS "referredId",
              tier_level AS "tierLevel", commission_percent AS "commissionPercent",
              created_at AS "createdAt"
         FROM referral_relations WHERE referrer_id = $1 ORDER BY tier_level ASC`,
      [referrerId],
    );
    return res.rows;
  }

  async tierStatsFor(referrerId: string): Promise<TierStats[]> {
    // One referred user can settle many bets. `count(*)` over this join counted
    // commission rows instead of people: three bets from one referee reported
    // referredCount: 3. Count the relation side once per user instead.
    const res = await this.pool.query<{ tier_level: number; count: string; percent: string; earned: string }>(
      `SELECT r.tier_level,
              count(DISTINCT r.referred_id)::text AS count,
              min(r.commission_percent) AS percent,
              COALESCE(sum(c.amount), 0)::text AS earned
         FROM referral_relations r
         LEFT JOIN referral_commissions c
                ON c.referrer_id = r.referrer_id AND c.referred_id = r.referred_id
         WHERE r.referrer_id = $1
         GROUP BY r.tier_level
         ORDER BY r.tier_level ASC`,
      [referrerId],
    );
    return res.rows.map((row) => ({
      tierLevel: row.tier_level,
      count: Number(row.count),
      commissionPercent: row.percent,
      earned: row.earned,
    }));
  }

  async insertCommission(input: InsertCommissionInput): Promise<CommissionRow | null> {
    // UNIQUE(bet_id, referrer_id) -> a redelivered bet.settled returns null
    // instead of paying the same referrer twice.
    const res = await this.pool.query<CommissionRow>(
      `INSERT INTO referral_commissions
         (referrer_id, referred_id, bet_id, round_id, tier_level, amount)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (bet_id, referrer_id) DO NOTHING
       RETURNING id, referrer_id AS "referrerId", referred_id AS "referredId", bet_id AS "betId",
                 round_id AS "roundId", tier_level AS "tierLevel", amount::text AS amount,
                 credited, created_at AS "createdAt"`,
      [input.referrerId, input.referredId, input.betId, input.roundId, input.tierLevel, input.amount],
    );
    return res.rows[0] ?? null;
  }

  async listUncredited(limit: number): Promise<CommissionRow[]> {
    const res = await this.pool.query<CommissionRow>(
      `SELECT id, referrer_id AS "referrerId", referred_id AS "referredId", bet_id AS "betId",
              round_id AS "roundId", tier_level AS "tierLevel", amount::text AS amount,
              credited, created_at AS "createdAt"
         FROM referral_commissions
        WHERE credited = false
        ORDER BY created_at ASC
        LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  async listUncreditedForReferrer(referrerId: string, limit: number): Promise<CommissionRow[]> {
    const res = await this.pool.query<CommissionRow>(
      `SELECT id, referrer_id AS "referrerId", referred_id AS "referredId", bet_id AS "betId",
              round_id AS "roundId", tier_level AS "tierLevel", amount::text AS amount,
              credited, created_at AS "createdAt"
         FROM referral_commissions
        WHERE referrer_id = $1 AND credited = false
        ORDER BY created_at ASC
        LIMIT $2`,
      [referrerId, limit],
    );
    return res.rows;
  }

  async getPendingAttempt(referrerId: string): Promise<CreditAttempt | null> {
    const res = await this.pool.query<CreditAttempt>(
      `SELECT id, referrer_id AS "referrerId", idempotency_key AS "idempotencyKey",
              commission_ids AS "commissionIds", amount::text AS amount, status,
              created_at AS "createdAt"
         FROM referral_credit_attempts
        WHERE referrer_id = $1 AND status = 'pending'
        ORDER BY created_at ASC
        LIMIT 1`,
      [referrerId],
    );
    return res.rows[0] ?? null;
  }

  async createAttempt(input: {
    referrerId: string;
    idempotencyKey: string;
    commissionIds: string[];
    amount: string;
  }): Promise<CreditAttempt | null> {
    // Bare ON CONFLICT DO NOTHING covers both the unique idempotency key and
    // the one-pending-attempt-per-referrer partial index. No row means another
    // caller already owns this payout; the caller must not credit the wallet.
    const res = await this.pool.query<CreditAttempt>(
      `INSERT INTO referral_credit_attempts
         (referrer_id, idempotency_key, commission_ids, amount)
       VALUES ($1, $2, $3::jsonb, $4::numeric)
       ON CONFLICT DO NOTHING
       RETURNING id, referrer_id AS "referrerId", idempotency_key AS "idempotencyKey",
                 commission_ids AS "commissionIds", amount::text AS amount, status,
                 created_at AS "createdAt"`,
      [input.referrerId, input.idempotencyKey, JSON.stringify(input.commissionIds), input.amount],
    );
    return res.rows[0] ?? null;
  }

  async markAttemptSettled(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE referral_credit_attempts
          SET status = 'settled', settled_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [id],
    );
  }

  async markCredited(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query(`UPDATE referral_commissions SET credited = true WHERE id = ANY($1::uuid[])`, [ids]);
  }

  async sumUncredited(referrerId: string): Promise<string> {
    const res = await this.pool.query<{ total: string }>(
      `SELECT COALESCE(sum(amount), 0)::text AS total FROM referral_commissions
        WHERE referrer_id = $1 AND credited = false`,
      [referrerId],
    );
    return res.rows[0]?.total ?? "0";
  }

  async listCommissions(referrerId: string, limit: number, offset: number): Promise<CommissionRow[]> {
    const res = await this.pool.query<CommissionRow>(
      `SELECT id, referrer_id AS "referrerId", referred_id AS "referredId", bet_id AS "betId",
              round_id AS "roundId", tier_level AS "tierLevel", amount::text AS amount,
              credited, created_at AS "createdAt"
         FROM referral_commissions
        WHERE referrer_id = $1
        ORDER BY created_at DESC
        LIMIT $2 OFFSET $3`,
      [referrerId, limit, offset],
    );
    return res.rows;
  }

  async countCommissions(referrerId: string): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM referral_commissions WHERE referrer_id = $1`,
      [referrerId],
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async deleteUserData(userId: string): Promise<void> {
    await this.pool.query(`DELETE FROM referral_codes WHERE user_id = $1`, [userId]);
    await this.pool.query(
      `DELETE FROM referral_relations WHERE referrer_id = $1 OR referred_id = $1`,
      [userId],
    );
  }
}
