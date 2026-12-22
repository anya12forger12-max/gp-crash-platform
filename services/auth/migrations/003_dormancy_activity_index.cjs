// Phase 58: the dormancy sweep scans for the oldest still-active sessions.
// A partial index keeps that scan proportional to active users, not all users.
const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS users_last_activity_idx
    ON users (last_activity_at)
    WHERE dormant_at IS NULL
  `);
};

const down = (pgm) => {
  pgm.sql("DROP INDEX IF EXISTS users_last_activity_idx");
};

module.exports = { up, down };
