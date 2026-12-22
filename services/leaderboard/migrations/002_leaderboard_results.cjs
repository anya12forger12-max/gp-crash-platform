const up = (pgm) => {
  // A score is not something a player submits. Game services record the
  // outcome here over the internal API; the public endpoint only references one
  // of these rows and the server derives the leaderboard value from it.
  pgm.createTable("leaderboard_results", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    user_id: { type: "uuid", notNull: true },
    username: { type: "varchar(32)", notNull: true },
    game_type: { type: "varchar(32)", notNull: true },
    result_value: { type: "integer", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
    consumed_at: { type: "timestamp with time zone" },
  });
  pgm.createIndex("leaderboard_results", ["user_id"]);

  // Nullable for rows created before the result flow existed; the unique index
  // still stops one result being published twice.
  pgm.addColumn("leaderboard_entries", { result_id: { type: "uuid" } });
  pgm.createIndex("leaderboard_entries", ["result_id"], { unique: true });
};

const down = (pgm) => {
  pgm.dropIndex("leaderboard_entries", ["result_id"], { unique: true, ifExists: true });
  pgm.dropColumn("leaderboard_entries", "result_id", { ifExists: true });
  pgm.dropTable("leaderboard_results", { ifExists: true, cascade: true });
};

module.exports = { up, down };
