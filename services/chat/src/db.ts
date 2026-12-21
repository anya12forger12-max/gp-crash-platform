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

export type ChatMessage = {
  id: string;
  room: string;
  user_id: string;
  username: string;
  content: string;
  created_at: string;
};

export type CreateMessageInput = {
  id: string;
  room: string;
  user_id: string;
  username: string;
  content: string;
};

export async function createMessage(pool: pg.Pool, input: CreateMessageInput): Promise<ChatMessage> {
  const result = await pool.query(
    `INSERT INTO chat_messages (id, room, user_id, username, content)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, room, user_id, username, content, created_at`,
    [input.id, input.room, input.user_id, input.username, input.content],
  );
  return result.rows[0] as ChatMessage;
}

export async function listMessages(pool: pg.Pool, room: string, limit: number = 50): Promise<ChatMessage[]> {
  // Defence in depth: every caller gets a finite, positive page size even if a
  // future route forgets to validate its query string.
  const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(1, Math.trunc(limit)), 100) : 50;
  const result = await pool.query(
    `SELECT id, room, user_id, username, content, created_at
     FROM chat_messages
     WHERE room = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [room, safeLimit],
  );
  return result.rows as ChatMessage[];
}

export type ChatRoom = {
  id: string;
  name: string;
  created_at: string;
};

export async function createRoom(pool: pg.Pool, id: string, name: string): Promise<ChatRoom> {
  const result = await pool.query(
    `INSERT INTO chat_rooms (id, name)
     VALUES ($1, $2)
     RETURNING id, name, created_at`,
    [id, name],
  );
  return result.rows[0] as ChatRoom;
}

/** Erase one player's messages (right to erasure). Rooms are shared and stay. */
export async function deleteUserMessages(pool: pg.Pool, userId: string): Promise<number> {
  const result = await pool.query(`DELETE FROM chat_messages WHERE user_id = $1`, [userId]);
  return result.rowCount ?? 0;
}

export async function listRooms(pool: pg.Pool): Promise<ChatRoom[]> {
  const result = await pool.query(`SELECT id, name, created_at FROM chat_rooms ORDER BY created_at DESC`);
  return result.rows as ChatRoom[];
}
