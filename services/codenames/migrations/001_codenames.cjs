const up = (pgm) => {
  pgm.createTable("codenames_games", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    session_id: { type: "uuid", notNull: true },
    host_id: { type: "uuid", notNull: true },
    red_team_words: { type: "text[]", notNull: true, default: pgm.func("ARRAY[]::text[]") },
    blue_team_words: { type: "text[]", notNull: true, default: pgm.func("ARRAY[]::text[]") },
    neutral_words: { type: "text[]", notNull: true, default: pgm.func("ARRAY[]::text[]") },
    assassin_word: { type: "varchar(64)", notNull: true, default: "" },
    status: { type: "varchar(16)", notNull: true, default: "setup" },
    current_team: { type: "varchar(8)", notNull: true, default: "red" },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
    ended_at: { type: "timestamp with time zone" },
  });
  pgm.createIndex("codenames_games", ["session_id"]);

  pgm.createTable("codenames_clues", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    game_id: { type: "uuid", notNull: true, references: "codenames_games(id)", onDelete: "CASCADE" },
    spymaster_id: { type: "uuid", notNull: true },
    word: { type: "varchar(32)", notNull: true },
    number: { type: "integer", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("codenames_clues", ["game_id"]);
}

const down = (pgm) => {
  pgm.dropTable("codenames_clues", { ifExists: true, cascade: true });
  pgm.dropTable("codenames_games", { ifExists: true, cascade: true });
};

module.exports = { up, down };
