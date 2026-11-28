// 03_DATABASE.md — History schema: bet ledger + leaderboard source.
// Run with `--schema history` (see package.json migrate script).
const up = (pgm) => {
  // The history service is the read model for bets: written from bet.settled and
  // queried by the player's history screens and the leaderboard. bet_id is the
  // PK, so a redelivered settlement cannot double-insert.
  pgm.createTable(
    "bet_history",
    {
      bet_id: { type: "uuid", primaryKey: true },
      user_id: { type: "uuid", notNull: true },
      username: { type: "varchar(32)" },
      round_id: { type: "uuid", notNull: true },
      game: { type: "varchar(32)", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      multiplier: { type: "numeric(10,2)" },
      payout: { type: "numeric(20,8)", notNull: true, default: 0 },
      status: { type: "varchar(16)", notNull: true }, // cashed_out | lost | cancelled
      server_seed_hash: { type: "varchar(64)" },
      client_seed: { type: "varchar(64)" },
      nonce: { type: "bigint" },
      placed_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      settled_at: { type: "timestamptz" },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("bet_history", ["user_id", "placed_at"], { name: "bet_history_user_idx" });
  pgm.createIndex("bet_history", ["round_id"], { name: "bet_history_round_idx" });
  // leaderboard aggregates by settled_at for the daily/weekly windows
  pgm.createIndex("bet_history", ["settled_at"], { name: "bet_history_settled_idx" });
  // Top wins reads only settled, positive crash payouts and orders by the same
  // three columns: keep that feed off a sort of the whole ledger.
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS bet_history_top_wins_idx
      ON bet_history (payout DESC, settled_at DESC, bet_id DESC)
      WHERE status = 'cashed_out' AND payout > 0 AND game = 'crash'
  `);

  // daily rollup so the leaderboard does not scan the whole ledger each request
  pgm.createTable(
    "leaderboard_daily",
    {
      day: { type: "date", notNull: true },
      user_id: { type: "uuid", notNull: true },
      username: { type: "varchar(32)" },
      total_payout: { type: "numeric(20,8)", notNull: true, default: 0 },
      total_wagered: { type: "numeric(20,8)", notNull: true, default: 0 },
      best_multiplier: { type: "numeric(10,2)", notNull: true, default: 0 },
      bets: { type: "integer", notNull: true, default: 0 },
    },
    { ifExists: false, primaryKey: ["day", "user_id"] },
  );
  pgm.createIndex("leaderboard_daily", ["day", "total_payout"], { name: "leaderboard_daily_rank_idx" });
};

const down = (pgm) => {
  pgm.dropTable("leaderboard_daily", { ifExists: true });
  pgm.dropTable("bet_history", { ifExists: true });
};

module.exports = { up, down };
