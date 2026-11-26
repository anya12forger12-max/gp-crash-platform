// Phase 58: match the public rank query's full ORDER BY so the top-N lookup
// does not sort the whole game's entries. Additive only.
const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS leaderboard_entries_rank_idx
    ON leaderboard_entries (game_type, score DESC, created_at ASC)
  `);
};

const down = (pgm) => {
  pgm.sql("DROP INDEX IF EXISTS leaderboard_entries_rank_idx");
};

module.exports = { up, down };
