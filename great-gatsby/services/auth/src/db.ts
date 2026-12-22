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

export type UserRow = {
  id: string;
  username: string;
  email: string;
  password_hash: string;
  avatar_url: string | null;
  created_at: string;
};

export type CreateUserInput = {
  id: string;
  username: string;
  email: string;
  password_hash: string;
};

export async function createUser(pool: pg.Pool, input: CreateUserInput): Promise<UserRow> {
  const result = await pool.query(
    `INSERT INTO users (id, username, email, password_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id, username, email, password_hash, avatar_url, created_at`,
    [input.id, input.username, input.email, input.password_hash],
  );
  return result.rows[0] as UserRow;
}

export async function getUserByEmail(pool: pg.Pool, email: string): Promise<UserRow | null> {
  const result = await pool.query(
    `SELECT id, username, email, password_hash, avatar_url, created_at
     FROM users WHERE email = $1`,
    [email],
  );
  return result.rows[0] as UserRow | null;
}

export async function getUserByUsername(pool: pg.Pool, username: string): Promise<UserRow | null> {
  const result = await pool.query(
    `SELECT id, username, email, password_hash, avatar_url, created_at
     FROM users WHERE username = $1`,
    [username],
  );
  return result.rows[0] as UserRow | null;
}

export async function getUserById(pool: pg.Pool, id: string): Promise<UserRow | null> {
  const result = await pool.query(
    `SELECT id, username, email, password_hash, avatar_url, created_at
     FROM users WHERE id = $1`,
    [id],
  );
  return result.rows[0] as UserRow | null;
}
