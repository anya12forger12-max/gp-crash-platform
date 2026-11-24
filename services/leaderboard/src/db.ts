import pg from "pg";

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getPool(connectionString: string): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString, max: 20 });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export type LeaderboardEntry = {
  id: string;
  user_id: string;
  username: string;
  game_type: string;
  score: number;
  created_at: string;
};

export type CreateLeaderboardEntryInput = {
  user_id: string;
  username: string;
  game_type: string;
  score: number;
};

export async function createLeaderboardEntry(
  pool: pg.Pool,
  input: CreateLeaderboardEntryInput,
): Promise<LeaderboardEntry> {
  const result = await pool.query(
    `INSERT INTO leaderboard_entries (user_id, username, game_type, score)
     VALUES ($1, $2, $3, $4)
     RETURNING id, user_id, username, game_type, score, created_at`,
    [input.user_id, input.username, input.game_type, input.score],
  );
  return result.rows[0] as LeaderboardEntry;
}

/**
 * Keep the best score per player and game, not one row per submission.
 *
 * The `WHERE` in the conflict clause makes a stale or replayed event a no-op
 * (null row) instead of overwriting a better result. Requires the unique
 * constraint added by the accompanying migration.
 */
export async function upsertBestScore(
  pool: pg.Pool,
  input: CreateLeaderboardEntryInput,
): Promise<LeaderboardEntry | null> {
  const result = await pool.query(
    `INSERT INTO leaderboard_entries (user_id, username, game_type, score)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, game_type) DO UPDATE
       SET username = EXCLUDED.username, score = EXCLUDED.score
       WHERE EXCLUDED.score > leaderboard_entries.score
     RETURNING id, user_id, username, game_type, score, created_at`,
    [input.user_id, input.username, input.game_type, input.score],
  );
  return (result.rows[0] as LeaderboardEntry | undefined) ?? null;
}

export async function getLeaderboard(
  pool: pg.Pool,
  gameType: string,
  limit: number = 50,
): Promise<LeaderboardEntry[]> {
  const result = await pool.query(
    `SELECT id, user_id, username, game_type, score, created_at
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
    `SELECT DISTINCT ON (game_type) id, user_id, username, game_type, score, created_at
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
