import type { Pool } from "pg";
import type { BetStatus } from "./history.js";

export interface BetHistoryRow {
  betId: string;
  userId: string;
  username: string | null;
  roundId: string;
  game: string;
  amount: string;
  multiplier: string | null;
  payout: string;
  status: BetStatus;
  serverSeedHash: string | null;
  clientSeed: string | null;
  nonce: string | null;
  placedAt: string;
  settledAt: string | null;
}

export interface RecordBetInput {
  betId: string;
  userId: string;
  username?: string | null;
  roundId: string;
  game: string;
  amount: string;
  multiplier?: string | null;
  payout: string;
  status: BetStatus;
  serverSeedHash?: string | null;
  clientSeed?: string | null;
  nonce?: string | null;
  placedAt?: string;
  settledAt?: string | null;
}

export interface BetFilter {
  userId: string;
  game?: string;
  status?: BetStatus;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

export interface HistoryRepository {
  record(input: RecordBetInput): Promise<BetHistoryRow | null>;
  findBet(betId: string): Promise<BetHistoryRow | null>;
  listBets(filter: BetFilter): Promise<BetHistoryRow[]>;
  countBets(filter: Omit<BetFilter, "limit" | "offset">): Promise<number>;
  leaderboard(from: Date, to: Date, limit: number): Promise<Array<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null }>>;
  recentForUser(userId: string, limit: number): Promise<BetHistoryRow[]>;
}

const COLUMNS = `bet_id AS "betId", user_id AS "userId", username, round_id AS "roundId", game,
                 amount::text AS amount, multiplier::text AS multiplier, payout::text AS payout,
                 status, server_seed_hash AS "serverSeedHash", client_seed AS "clientSeed",
                 nonce::text AS nonce, placed_at AS "placedAt", settled_at AS "settledAt"`;

export class PgHistoryRepository implements HistoryRepository {
  constructor(private readonly pool: Pool) {}

  async record(input: RecordBetInput): Promise<BetHistoryRow | null> {
    // bet_id is the PK, so a redelivered bet.settled is a no-op
    const res = await this.pool.query<BetHistoryRow>(
      `INSERT INTO bet_history
         (bet_id, user_id, username, round_id, game, amount, multiplier, payout, status,
          server_seed_hash, client_seed, nonce, placed_at, settled_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, COALESCE($13::timestamptz, now()), $14)
       ON CONFLICT (bet_id) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        input.betId, input.userId, input.username ?? null, input.roundId, input.game, input.amount,
        input.multiplier ?? null, input.payout, input.status, input.serverSeedHash ?? null,
        input.clientSeed ?? null, input.nonce ?? null, input.placedAt ?? null, input.settledAt ?? null,
      ],
    );
    return res.rows[0] ?? null;
  }

  async findBet(betId: string): Promise<BetHistoryRow | null> {
    const res = await this.pool.query<BetHistoryRow>(`SELECT ${COLUMNS} FROM bet_history WHERE bet_id = $1`, [betId]);
    return res.rows[0] ?? null;
  }

  private where(filter: Omit<BetFilter, "limit" | "offset">): { sql: string; params: unknown[] } {
    const clauses = ["user_id = $1"];
    const params: unknown[] = [filter.userId];
    if (filter.game) {
      params.push(filter.game);
      clauses.push(`game = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filter.from) {
      params.push(filter.from);
      clauses.push(`placed_at >= $${params.length}::timestamptz`);
    }
    if (filter.to) {
      params.push(filter.to);
      clauses.push(`placed_at < $${params.length}::timestamptz`);
    }
    return { sql: clauses.join(" AND "), params };
  }

  async listBets(filter: BetFilter): Promise<BetHistoryRow[]> {
    const { sql, params } = this.where(filter);
    const res = await this.pool.query<BetHistoryRow>(
      `SELECT ${COLUMNS} FROM bet_history WHERE ${sql} ORDER BY placed_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );
    return res.rows;
  }

  async countBets(filter: Omit<BetFilter, "limit" | "offset">): Promise<number> {
    const { sql, params } = this.where(filter);
    const res = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM bet_history WHERE ${sql}`,
      params,
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async leaderboard(
    from: Date,
    to: Date,
    limit: number,
  ): Promise<Array<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null }>> {
    // only settled wins count toward a leaderboard: a placed-but-unsettled bet
    // has no payout, and cancelled bets must never rank
    const res = await this.pool.query<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null }>(
      `SELECT user_id AS "userId",
              max(username) AS username,
              sum(payout)::text AS "totalPayout",
              max(multiplier)::text AS "bestMultiplier"
         FROM bet_history
        WHERE status = 'cashed_out'
          AND settled_at >= $1
          AND settled_at <  $2
        GROUP BY user_id
        ORDER BY sum(payout) DESC
        LIMIT $3`,
      [from.toISOString(), to.toISOString(), limit],
    );
    return res.rows;
  }

  async recentForUser(userId: string, limit: number): Promise<BetHistoryRow[]> {
    const res = await this.pool.query<BetHistoryRow>(
      `SELECT ${COLUMNS} FROM bet_history WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2`,
      [userId, limit],
    );
    return res.rows;
  }
}
