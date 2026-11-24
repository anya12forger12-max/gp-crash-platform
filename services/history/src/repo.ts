import { createHash } from "node:crypto";
import type { Pool } from "pg";
import Decimal from "decimal.js";
import type { BetStatus } from "./history.js";

/** Closed set of leaderboard categories; the SQL ordering is mapped from this. */
export type LeaderboardCategory = "winnings" | "wagered" | "best_multiplier" | "streak";

export const LEADERBOARD_CATEGORIES: readonly LeaderboardCategory[] = [
  "winnings",
  "wagered",
  "best_multiplier",
  "streak",
];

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
  leaderboardCategorised(
    from: Date,
    to: Date,
    limit: number,
    category: LeaderboardCategory,
  ): Promise<Array<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null; totalWagered: string; bets: number; bestStreak: number }>>;
  gameAnalytics(from: Date, to: Date): Promise<{
    bets: number;
    settled: number;
    totalWagered: string;
    totalPayout: string;
    ggr: string;
    rtpPercent: string;
    avgBet: string;
    avgPayout: string;
    winRate: string;
    bestMultiplier: string | null;
  }>;
  recentForUser(userId: string, limit: number): Promise<BetHistoryRow[]>;
  /** Anonymise retained rows for GDPR erasure; returns the number of bet rows changed. */
  anonymiseUser(userId: string): Promise<number>;
}

/**
 * Non-reversible replacement id for a GDPR-erased account. A SHA-256 digest of
 * the id under a fixed domain separator fits the uuid column, so no schema
 * change is needed and the original id cannot be recovered from the row. The
 * digest is deterministic so repeated erasures/redeliveries stay consistent.
 */
export function anonymisedUserId(userId: string): string {
  const digest = createHash("sha256").update("gp-history-erasure:").update(userId).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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

  /**
   * Categorised leaderboard.
   *
   * `category` is a closed enum mapped to an ORDER BY, never interpolated from
   * the request as SQL. The previous single-purpose version ordered by payout
   * only; "most consecutive wins" needs a streak, and streaks cannot be summed,
   * so they are computed with window functions over the settled history.
   */
  async leaderboardCategorised(
    from: Date,
    to: Date,
    limit: number,
    category: LeaderboardCategory,
  ): Promise<Array<{ userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null; totalWagered: string; bets: number; bestStreak: number }>> {
    const orders: Record<LeaderboardCategory, string> = {
      // the ORDER BY must use the same filtered aggregates as the SELECT, or a
      // user who wagered heavily and lost would out-rank one who actually won
      winnings: "sum(payout) FILTER (WHERE status = 'cashed_out') DESC NULLS LAST",
      wagered: 'sum(amount) DESC NULLS LAST',
      best_multiplier: "max(multiplier) FILTER (WHERE status = 'cashed_out') DESC NULLS LAST",
      // the alias is quoted because the output column is camelCase; ORDER BY
      // resolves the alias as written, so it has to match exactly
      streak: '"bestStreak" DESC NULLS LAST, sum(payout) FILTER (WHERE status = \'cashed_out\') DESC NULLS LAST',
    };
    // a streak is the longest run of consecutive cashed-out bets, so a loss
    // resets it. computed once in a CTE and then aggregated per user.
    const res = await this.pool.query<{
      userId: string; username: string | null; totalPayout: string; bestMultiplier: string | null;
      totalWagered: string; bets: number; bestStreak: number;
    }>(
      `WITH ordered AS (
         -- Every settled bet, wins AND losses. The previous version filtered to
         -- status = 'cashed_out', which silently dropped the losses and made
         -- the "a loss resets the streak" branch below dead code: a user who won
         -- five, lost, then won three was ranked with a streak of eight.
         SELECT user_id, username, amount, payout, multiplier, status, settled_at,
                row_number() OVER (PARTITION BY user_id ORDER BY settled_at, bet_id) AS rn
         FROM bet_history
         WHERE status IN ('cashed_out', 'lost') AND settled_at >= $1 AND settled_at < $2
       ),
       streaks AS (
         -- status is carried through, not just consumed here: the next stage
         -- needs it to tell a loss from a win. Omitting it from this projection
         -- made every categorised leaderboard query fail, because the following
         -- stage referenced a column the CTE did not carry. No unit test could
         -- see it -- the in-memory fake does not execute SQL at all.
         SELECT user_id, username, amount, payout, multiplier, status,
                sum(CASE WHEN rn = 1 OR status = 'lost' OR payout::numeric <= 0 THEN 1 ELSE 0 END)
                  OVER (PARTITION BY user_id ORDER BY rn) AS streak_group
         FROM ordered
       ),
       marked AS (
         -- status is carried through this stage too, because the final SELECT
         -- filters on it to count only money actually paid out
         SELECT user_id, username, amount, payout, multiplier, status, streak_group,
                -- Position within the current winning run.
                --
                -- A conditional count, not row_number inside a CASE. The window
                -- function is evaluated over every row in the partition *before*
                -- the CASE can discard any of them, so a loss still consumed a
                -- position and the win after it was numbered 2 -- reporting a
                -- streak of 2 for a single win that followed a loss. FILTER is
                -- applied inside the aggregate, so only the wins are counted.
                count(*) FILTER (WHERE payout::numeric > 0 AND status <> 'lost')
                  OVER (PARTITION BY user_id, streak_group ORDER BY streak_group) AS pos_in_streak
         FROM streaks
       )
       SELECT user_id AS "userId",
              max(username) AS username,
              -- rankings sum only what was actually paid out, so a leaderboard is
              -- measured in money won rather than in bets placed
              sum(payout) FILTER (WHERE status = 'cashed_out')::text AS "totalPayout",
              max(multiplier) FILTER (WHERE status = 'cashed_out')::text AS "bestMultiplier",
              sum(amount)::text AS "totalWagered",
              count(*)::int AS bets,
              -- Aliased in camelCase to match the declared return type and
              -- maskOrdered, which drops the field entirely when it is undefined.
              -- The previous snake_case alias meant the streak ranked correctly
              -- in SQL and then never reached the client at all: pg keys each row
              -- by the alias exactly as written, and the in-memory fake returns
              -- the camelCase key directly, so no unit test could see it.
              coalesce(max(pos_in_streak), 0)::int AS "bestStreak"
      FROM marked
       GROUP BY user_id
       ORDER BY ${orders[category]}
       LIMIT $3`,
      [from.toISOString(), to.toISOString(), limit],
    );
    return res.rows;
  }

  /**
   * Operator analytics over a window: volume, win/loss, RTP, average bet.
   *
   * RTP is the number a regulator and an operator both care about, and it is the
   * one metric that must be computable without trusting any service's own
   * reporting -- so it is derived from the bet ledger here, which is the
   * settlement record of truth.
   */
  async gameAnalytics(
    from: Date,
    to: Date,
  ): Promise<{
    bets: number;
    settled: number;
    totalWagered: string;
    totalPayout: string;
    ggr: string;
    rtpPercent: string;
    avgBet: string;
    avgPayout: string;
    winRate: string;
    bestMultiplier: string | null;
  }> {
    const res = await this.pool.query<Record<string, string | number | null>>(
      `SELECT count(*)::int AS bets,
              count(*) FILTER (WHERE status = 'cashed_out')::int AS settled,
              coalesce(sum(amount), 0)::text AS "totalWagered",
              coalesce(sum(payout), 0)::text AS "totalPayout",
              coalesce(max(multiplier), 0)::text AS "bestMultiplier",
              coalesce(avg(amount), 0)::text AS "avgBet",
              coalesce(avg(payout) FILTER (WHERE status = 'cashed_out'), 0)::text AS "avgPayout"
       FROM bet_history
       WHERE placed_at >= $1 AND placed_at < $2`,
      [from.toISOString(), to.toISOString()],
    );
    const row = res.rows[0] ?? {};
    const totalWagered = String(row.totalWagered ?? "0");
    const totalPayout = String(row.totalPayout ?? "0");
    const bets = Number(row.bets ?? 0);
    const settled = Number(row.settled ?? 0);
    const wageredNum = Number(totalWagered);
    // RTP = payout / wagered. GGR is its complement: what the house keeps.
    // All money-derived values here use Decimal, never float subtraction:
    // floats suffer catastrophic cancellation on near-equal totals, whose
    // absolute error (~ULP at USDT magnitudes) exceeds the 1e-8 resolution.
    // The test fake mirrors this exactly so tests assert the real contract.
    const rtpExact = wageredNum > 0 ? new Decimal(totalPayout).div(totalWagered).times(100) : new Decimal(0);
    return {
      bets,
      settled,
      totalWagered,
      totalPayout,
      ggr: new Decimal(totalWagered).minus(totalPayout).toFixed(8),
      rtpPercent: rtpExact.toFixed(4),
      avgBet: String(row.avgBet ?? "0"),
      avgPayout: String(row.avgPayout ?? "0"),
      winRate: settled > 0 ? ((settled / bets) * 100).toFixed(4) : "0.0000",
      bestMultiplier: row.bestMultiplier === null ? null : String(row.bestMultiplier),
    };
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

  /**
   * GDPR right-to-erasure: the ledger is retained for audit/compliance, but it
   * must no longer identify the person. Both the bet rows and their daily
   * rollups are rewritten in one transaction so a partial erasure cannot leave
   * a back door to the original id.
   */
  async anonymiseUser(userId: string): Promise<number> {
    const token = anonymisedUserId(userId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        "UPDATE bet_history SET user_id = $2, username = NULL WHERE user_id = $1",
        [userId, token],
      );
      await client.query(
        "UPDATE leaderboard_daily SET user_id = $2, username = NULL WHERE user_id = $1",
        [userId, token],
      );
      await client.query("COMMIT");
      return updated.rowCount ?? 0;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}
