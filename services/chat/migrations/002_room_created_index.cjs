// Phase 58: chat history is always read as "newest first for one room".
// A composite index satisfies the ORDER BY without a separate sort.
const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS chat_messages_room_created_idx
    ON chat_messages (room, created_at DESC)
  `);
};

const down = (pgm) => {
  pgm.sql("DROP INDEX IF EXISTS chat_messages_room_created_idx");
};

module.exports = { up, down };
