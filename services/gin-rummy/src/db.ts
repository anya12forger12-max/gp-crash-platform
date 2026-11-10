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

export type GinRummyGame = {
  id: string;
  session_id: string;
  player1_id: string;
  player2_id: string | null;
  player1_hand: number[];
  player2_hand: number[];
  discard_pile: number[];
  stock_pile: number[];
  status: "waiting" | "active" | "ended";
  current_turn: string | null;
  winner_id: string | null;
  created_at: string;
  ended_at: string | null;
};

export type CreateGameInput = {
  id: string;
  session_id: string;
  player1_id: string;
};

export async function createGame(pool: pg.Pool, input: CreateGameInput): Promise<GinRummyGame> {
  const result = await pool.query(
    `INSERT INTO gin_rummy_games (id, session_id, player1_id)
     VALUES ($1, $2, $3)
     RETURNING id, session_id, player1_id, player2_id, player1_hand, player2_hand, discard_pile, stock_pile, status, current_turn, winner_id, created_at, ended_at`,
    [input.id, input.session_id, input.player1_id],
  );
  return result.rows[0] as GinRummyGame;
}

export async function getGame(pool: pg.Pool, id: string): Promise<GinRummyGame | null> {
  const result = await pool.query(
    `SELECT id, session_id, player1_id, player2_id, player1_hand, player2_hand, discard_pile, stock_pile, status, current_turn, winner_id, created_at, ended_at
     FROM gin_rummy_games WHERE id = $1`,
    [id],
  );
  return result.rows[0] as GinRummyGame | null;
}

export async function joinGame(pool: pg.Pool, id: string, player2_id: string): Promise<GinRummyGame> {
  const result = await pool.query(
    `UPDATE gin_rummy_games SET player2_id = $2, status = 'active', current_turn = $2 WHERE id = $1
     RETURNING id, session_id, player1_id, player2_id, player1_hand, player2_hand, discard_pile, stock_pile, status, current_turn, winner_id, created_at, ended_at`,
    [id, player2_id],
  );
  return result.rows[0] as GinRummyGame;
}

export async function setGameStatus(pool: pg.Pool, id: string, status: string, winnerId: string | null): Promise<void> {
  await pool.query(
    `UPDATE gin_rummy_games SET status = $2, winner_id = $3, ended_at = now() WHERE id = $1`,
    [id, status, winnerId],
  );
}
