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

export type PictionaryRound = {
  id: string;
  session_id: string;
  word: string;
  drawer_id: string;
  status: "drawing" | "guessing" | "ended";
  started_at: string;
  ended_at: string | null;
  winner_id: string | null;
};

export type CreateRoundInput = {
  id: string;
  session_id: string;
  word: string;
  drawer_id: string;
};

export async function createRound(pool: pg.Pool, input: CreateRoundInput): Promise<PictionaryRound> {
  const result = await pool.query(
    `INSERT INTO pictionary_rounds (id, session_id, word, drawer_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, session_id, word, drawer_id, status, started_at, ended_at, winner_id`,
    [input.id, input.session_id, input.word, input.drawer_id],
  );
  return result.rows[0] as PictionaryRound;
}

export async function getRound(pool: pg.Pool, id: string): Promise<PictionaryRound | null> {
  const result = await pool.query(
    `SELECT id, session_id, word, drawer_id, status, started_at, ended_at, winner_id
     FROM pictionary_rounds WHERE id = $1`,
    [id],
  );
  return result.rows[0] as PictionaryRound | null;
}

export async function endRound(pool: pg.Pool, id: string, winnerId: string | null): Promise<void> {
  await pool.query(
    `UPDATE pictionary_rounds SET status = 'ended', ended_at = now(), winner_id = $2 WHERE id = $1`,
    [id, winnerId],
  );
}

export type Guess = {
  id: string;
  round_id: string;
  user_id: string;
  username: string;
  guess: string;
  correct: boolean;
  created_at: string;
};

export async function submitGuess(pool: pg.Pool, input: {
  id: string;
  round_id: string;
  user_id: string;
  username: string;
  guess: string;
  correct: boolean;
}): Promise<Guess> {
  const result = await pool.query(
    `INSERT INTO pictionary_guesses (id, round_id, user_id, username, guess, correct)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, round_id, user_id, username, guess, correct, created_at`,
    [input.id, input.round_id, input.user_id, input.username, input.guess, input.correct],
  );
  return result.rows[0] as Guess;
}

export async function getGuessesForRound(pool: pg.Pool, roundId: string): Promise<Guess[]> {
  const result = await pool.query(
    `SELECT id, round_id, user_id, username, guess, correct, created_at
     FROM pictionary_guesses WHERE round_id = $1
     ORDER BY created_at ASC`,
    [roundId],
  );
  return result.rows as Guess[];
}

export type Word = {
  id: string;
  word: string;
  difficulty: string;
  category: string;
};

export async function getRandomWord(pool: pg.Pool): Promise<Word> {
  const result = await pool.query(
    `SELECT id, word, difficulty, category FROM pictionary_words
     ORDER BY random() LIMIT 1`,
  );
  return result.rows[0] as Word;
}
