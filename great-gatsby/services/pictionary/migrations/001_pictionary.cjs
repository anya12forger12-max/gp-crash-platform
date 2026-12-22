const up = (pgm) => {
  pgm.createTable("pictionary_rounds", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    session_id: { type: "uuid", notNull: true },
    word: { type: "varchar(64)", notNull: true },
    drawer_id: { type: "uuid", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "drawing" },
    started_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
    ended_at: { type: "timestamp with time zone" },
    winner_id: { type: "uuid" },
  });
  pgm.createIndex("pictionary_rounds", ["session_id"]);

  pgm.createTable("pictionary_guesses", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    round_id: { type: "uuid", notNull: true, references: "pictionary_rounds(id)", onDelete: "CASCADE" },
    user_id: { type: "uuid", notNull: true },
    username: { type: "varchar(32)", notNull: true },
    guess: { type: "varchar(100)", notNull: true },
    correct: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("pictionary_guesses", ["round_id"]);

  pgm.createTable("pictionary_words", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    word: { type: "varchar(64)", notNull: true },
    difficulty: { type: "varchar(16)", notNull: true },
    category: { type: "varchar(32)", notNull: true },
  });
  pgm.createIndex("pictionary_words", ["difficulty"]);
}

const down = (pgm) => {
  pgm.dropTable("pictionary_words", { ifExists: true, cascade: true });
  pgm.dropTable("pictionary_guesses", { ifExists: true, cascade: true });
  pgm.dropTable("pictionary_rounds", { ifExists: true, cascade: true });
};

module.exports = { up, down };
