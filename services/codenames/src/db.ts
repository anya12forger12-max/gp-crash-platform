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

export type CodenamesGame = {
  id: string;
  session_id: string;
  host_id: string;
  red_team_words: string[];
  blue_team_words: string[];
  neutral_words: string[];
  assassin_word: string;
  status: "setup" | "active" | "ended";
  current_team: "red" | "blue";
  created_at: string;
  ended_at: string | null;
};

export type CreateGameInput = {
  id: string;
  session_id: string;
  host_id: string;
};

export async function createGame(pool: pg.Pool, input: CreateGameInput): Promise<CodenamesGame> {
  const result = await pool.query(
    `INSERT INTO codenames_games (id, session_id, host_id)
     VALUES ($1, $2, $3)
     RETURNING id, session_id, host_id, red_team_words, blue_team_words, neutral_words, assassin_word, status, current_team, created_at, ended_at`,
    [input.id, input.session_id, input.host_id],
  );
  return result.rows[0] as CodenamesGame;
}

export async function getGame(pool: pg.Pool, id: string): Promise<CodenamesGame | null> {
  const result = await pool.query(
    `SELECT id, session_id, host_id, red_team_words, blue_team_words, neutral_words, assassin_word, status, current_team, created_at, ended_at
     FROM codenames_games WHERE id = $1`,
    [id],
  );
  return result.rows[0] as CodenamesGame | null;
}

export async function setGameStatus(pool: pg.Pool, id: string, status: string): Promise<void> {
  await pool.query(`UPDATE codenames_games SET status = $2 WHERE id = $1`, [id, status]);
}

export type Clue = {
  id: string;
  game_id: string;
  spymaster_id: string;
  word: string;
  number: number;
  created_at: string;
};

export async function submitClue(pool: pg.Pool, input: {
  id: string;
  game_id: string;
  spymaster_id: string;
  word: string;
  number: number;
}): Promise<Clue> {
  const result = await pool.query(
    `INSERT INTO codenames_clues (id, game_id, spymaster_id, word, number)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, game_id, spymaster_id, word, number, created_at`,
    [input.id, input.game_id, input.spymaster_id, input.word, input.number],
  );
  return result.rows[0] as Clue;
}

export async function getCluesForGame(pool: pg.Pool, gameId: string): Promise<Clue[]> {
  const result = await pool.query(
    `SELECT id, game_id, spymaster_id, word, number, created_at
     FROM codenames_clues WHERE game_id = $1
     ORDER BY created_at DESC`,
    [gameId],
  );
  return result.rows as Clue[];
}
