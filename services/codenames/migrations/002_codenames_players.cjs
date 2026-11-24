const up = (pgm) => {
  // Who is seated in a game is server state, not something a client can claim
  // in a request. The host is seated as the spymaster when the game is created
  // (see the INSERT ... SELECT in createGame); everyone else joins as a guesser
  // and never receives the secret word layout.
  pgm.createTable("codenames_players", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    game_id: { type: "uuid", notNull: true, references: "codenames_games(id)", onDelete: "CASCADE" },
    user_id: { type: "uuid", notNull: true },
    role: { type: "varchar(16)", notNull: true, default: "guesser" },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("codenames_players", ["game_id", "user_id"], { unique: true });
  pgm.createIndex("codenames_players", ["user_id"]);
};

const down = (pgm) => {
  pgm.dropTable("codenames_players", { ifExists: true, cascade: true });
};

module.exports = { up, down };
