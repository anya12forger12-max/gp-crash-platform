import pg from "pg";

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getPool(connectionString: string): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString, max: 20 });
  }
  return pool;
}

/** Erase a player's leaderboard rows (right to erasure). */
export async function deleteUserData(pool: pg.Pool, userId: string): Promise<{ entries: number; results: number }> {
  const results = await pool.query(`DELETE FROM leaderboard_results WHERE user_id = $1`, [userId]);
  const entries = await pool.query(`DELETE FROM leaderboard_entries WHERE user_id = $1`, [userId]);
  return { entries: entries.rowCount ?? 0, results: results.rowCount ?? 0 };
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export const MAX_LEADERBOARD_SCORE = 1_000_000;

/**
 * The leaderboard's score is a function of a stored game result. No player
 * input reaches this calculation: the value is read from trusted server state
 * and capped at a sane maximum.
 */
export function scoreFromResult(resultValue: unknown): number | null {
  if (typeof resultValue !== "number" || !Number.isSafeInteger(resultValue) || resultValue < 0) {
    return null;
  }
  return Math.min(resultValue, MAX_LEADERBOARD_SCORE);
}

export type LeaderboardEntry = {
  id: string;
  user_id: string;
  username: string;
  game_type: string;
  score: number;
  result_id: string | null;
  created_at: string;
};

/** A result recorded by a trusted game service, never by a player. */
export type GameResult = {
  id: string;
  user_id: string;
  username: string;
  game_type: string;
  result_value: number;
  created_at: string;
  consumed_at: string | null;
};

export type RecordResultInput = {
  id: string;
  user_id: string;
  username: string;
  game_type: string;
  result_value: number;
};

export async function recordGameResult(pool: pg.Pool, input: RecordResultInput): Promise<GameResult> {
  const result = await pool.query(
    `INSERT INTO leaderboard_results (id, user_id, username, game_type, result_value)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id) DO NOTHING
     RETURNING id, user_id, username, game_type, result_value, created_at, consumed_at`,
    [input.id, input.user_id, input.username, input.game_type, input.result_value],
  );
  if (result.rows[0]) return result.rows[0] as GameResult;
  const existing = await getGameResult(pool, input.id);
  if (!existing) throw new Error("recorded game result disappeared before it could be read");
  return existing;
}

export async function getGameResult(pool: pg.Pool, id: string): Promise<GameResult | null> {
  const result = await pool.query(
    `SELECT id, user_id, username, game_type, result_value, created_at, consumed_at
     FROM leaderboard_results WHERE id = $1`,
    [id],
  );
  return (result.rows[0] as GameResult | undefined) ?? null;
}

/**
 * Publish a score derived from an authoritative result. The row is locked and
 * consumed in the same transaction as the entry insert, so a replay cannot
 * duplicate the score and an unpicked row cannot be published by a stranger.
 */
export type PublishOutcome =
  | { ok: true; entry: LeaderboardEntry }
  | { ok: false; reason: "not_found" | "owner_mismatch" | "game_type_mismatch" | "already_used" | "invalid_score" };

export async function publishResultScore(
  pool: pg.Pool,
  input: { result_id: string; user_id: string; game_type: string },
): Promise<PublishOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id, user_id, username, game_type, result_value, created_at, consumed_at
       FROM leaderboard_results WHERE id = $1 FOR UPDATE`,
      [input.result_id],
    );
    const row = found.rows[0] as GameResult | undefined;
    if (!row) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_found" };
    }
    if (row.user_id !== input.user_id) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "owner_mismatch" };
    }
    if (row.game_type !== input.game_type) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "game_type_mismatch" };
    }
    if (row.consumed_at !== null) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "already_used" };
    }
    const score = scoreFromResult(row.result_value);
    if (score === null) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "invalid_score" };
    }

    const inserted = await client.query(
      `INSERT INTO leaderboard_entries (user_id, username, game_type, score, result_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, username, game_type, score, result_id, created_at`,
      [row.user_id, row.username, row.game_type, score, row.id],
    );
    await client.query(`UPDATE leaderboard_results SET consumed_at = now() WHERE id = $1`, [row.id]);
    await client.query("COMMIT");
    return { ok: true, entry: inserted.rows[0] as LeaderboardEntry };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getLeaderboard(
  pool: pg.Pool,
  gameType: string,
  limit: number = 50,
): Promise<LeaderboardEntry[]> {
  const result = await pool.query(
    `SELECT id, user_id, username, game_type, score, result_id, created_at
     FROM leaderboard_entries
     WHERE game_type = $1
     ORDER BY score DESC, created_at ASC
     LIMIT $2`,
    [gameType, limit],
  );
  return result.rows as LeaderboardEntry[];
}

export async function getUserBestScores(
  pool: pg.Pool,
  userId: string,
): Promise<LeaderboardEntry[]> {
  const result = await pool.query(
    `SELECT DISTINCT ON (game_type) id, user_id, username, game_type, score, result_id, created_at
     FROM leaderboard_entries
     WHERE user_id = $1
     ORDER BY game_type, score DESC, created_at ASC`,
    [userId],
  );
  return result.rows as LeaderboardEntry[];
}

export type UserStats = {
  user_id: string;
  username: string;
  total_games: number;
  total_score: number;
  best_score: number;
};

export async function getUserStats(pool: pg.Pool, userId: string): Promise<UserStats | null> {
  const result = await pool.query(
    `SELECT user_id, username,
             COUNT(*) as total_games,
             SUM(score) as total_score,
             MAX(score) as best_score
      FROM leaderboard_entries
      WHERE user_id = $1
      GROUP BY user_id, username`,
    [userId],
  );
  return result.rows[0] as UserStats | null;
}
