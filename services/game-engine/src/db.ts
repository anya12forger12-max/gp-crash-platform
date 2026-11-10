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

export type GameSession = {
  id: string;
  game_type: string;
  status: string;
  host_id: string;
  created_at: string;
  ended_at: string | null;
};

export type CreateSessionInput = {
  id: string;
  game_type: string;
  host_id: string;
};

export async function createSession(pool: pg.Pool, input: CreateSessionInput): Promise<GameSession> {
  const result = await pool.query(
    `INSERT INTO game_sessions (id, game_type, host_id)
     VALUES ($1, $2, $3)
     RETURNING id, game_type, status, host_id, created_at, ended_at`,
    [input.id, input.game_type, input.host_id],
  );
  return result.rows[0] as GameSession;
}

export async function getSession(pool: pg.Pool, id: string): Promise<GameSession | null> {
  const result = await pool.query(
    `SELECT id, game_type, status, host_id, created_at, ended_at
     FROM game_sessions WHERE id = $1`,
    [id],
  );
  return result.rows[0] as GameSession | null;
}

export async function endSession(pool: pg.Pool, id: string): Promise<void> {
  await pool.query(`UPDATE game_sessions SET status = 'ended', ended_at = now() WHERE id = $1`, [id]);
}

export type SessionPlayer = {
  id: string;
  session_id: string;
  user_id: string;
  joined_at: string;
};

export async function joinSession(pool: pg.Pool, sessionId: string, userId: string): Promise<SessionPlayer> {
  const result = await pool.query(
    `INSERT INTO game_players (session_id, user_id)
     VALUES ($1, $2)
     RETURNING id, session_id, user_id, joined_at`,
    [sessionId, userId],
  );
  return result.rows[0] as SessionPlayer;
}

export async function listSessionPlayers(pool: pg.Pool, sessionId: string): Promise<SessionPlayer[]> {
  const result = await pool.query(
    `SELECT id, session_id, user_id, joined_at FROM game_players WHERE session_id = $1 ORDER BY joined_at ASC`,
    [sessionId],
  );
  return result.rows as SessionPlayer[];
}
