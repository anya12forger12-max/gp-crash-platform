// Phase 58 query indexes for the public leaderboards and analytics rollups.
// Additive only: no rows, constraints or response shapes change.
const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS bet_history_status_settled_idx
    ON bet_history (status, settled_at DESC)
  `);
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS bet_history_placed_at_idx
    ON bet_history (placed_at)
  `);
};

const down = (pgm) => {
  pgm.sql("DROP INDEX IF EXISTS bet_history_status_settled_idx");
  pgm.sql("DROP INDEX IF EXISTS bet_history_placed_at_idx");
};

module.exports = { up, down };
