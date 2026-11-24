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

export type CodenamesRole = "spymaster" | "guesser";

export type CodenamesPlayer = {
  id: string;
  game_id: string;
  user_id: string;
  role: CodenamesRole;
  created_at: string;
};

const GAME_COLUMNS = `id, session_id, host_id, red_team_words, blue_team_words, neutral_words, assassin_word, status, current_team, created_at, ended_at`;

export async function createGame(pool: pg.Pool, input: CreateGameInput): Promise<CodenamesGame> {
  // Seat the host in the same statement: a game without a spymaster would have
  // nobody entitled to the word layout, and a second statement could fail
  // between the insert and the seat.
  const result = await pool.query(
    `WITH created AS (
       INSERT INTO codenames_games (id, session_id, host_id)
       VALUES ($1, $2, $3)
       RETURNING ${GAME_COLUMNS}
     ), seated AS (
       INSERT INTO codenames_players (game_id, user_id, role)
       SELECT id, $3, 'spymaster' FROM created
     )
     SELECT ${GAME_COLUMNS} FROM created`,
    [input.id, input.session_id, input.host_id],
  );
  return result.rows[0] as CodenamesGame;
}

export async function getGamePlayer(
  pool: pg.Pool,
  gameId: string,
  userId: string,
): Promise<CodenamesPlayer | null> {
  const result = await pool.query(
    `SELECT id, game_id, user_id, role, created_at
     FROM codenames_players WHERE game_id = $1 AND user_id = $2`,
    [gameId, userId],
  );
  return (result.rows[0] as CodenamesPlayer | undefined) ?? null;
}

export async function addGamePlayer(
  pool: pg.Pool,
  input: { game_id: string; user_id: string; role: CodenamesRole },
): Promise<CodenamesPlayer> {
  const result = await pool.query(
    `INSERT INTO codenames_players (game_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (game_id, user_id) DO UPDATE SET role = codenames_players.role
     RETURNING id, game_id, user_id, role, created_at`,
    [input.game_id, input.user_id, input.role],
  );
  return result.rows[0] as CodenamesPlayer;
}

export async function getGame(pool: pg.Pool, id: string): Promise<CodenamesGame | null> {
  const result = await pool.query(
    `SELECT ${GAME_COLUMNS}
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
