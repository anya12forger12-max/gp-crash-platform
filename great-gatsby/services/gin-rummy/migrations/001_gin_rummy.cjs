const up = (pgm) => {
  pgm.createTable("gin_rummy_games", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    session_id: { type: "uuid", notNull: true },
    player1_id: { type: "uuid", notNull: true },
    player2_id: { type: "uuid" },
    player1_hand: { type: "integer[]", notNull: true, default: pgm.func("ARRAY[]::integer[]") },
    player2_hand: { type: "integer[]", notNull: true, default: pgm.func("ARRAY[]::integer[]") },
    discard_pile: { type: "integer[]", notNull: true, default: pgm.func("ARRAY[]::integer[]") },
    stock_pile: { type: "integer[]", notNull: true, default: pgm.func("ARRAY[]::integer[]") },
    status: { type: "varchar(16)", notNull: true, default: "waiting" },
    current_turn: { type: "uuid" },
    winner_id: { type: "uuid" },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
    ended_at: { type: "timestamp with time zone" },
  });
  pgm.createIndex("gin_rummy_games", ["session_id"]);
  pgm.createIndex("gin_rummy_games", ["player1_id"]);
  pgm.createIndex("gin_rummy_games", ["player2_id"]);
}

const down = (pgm) => {
  pgm.dropTable("gin_rummy_games", { ifExists: true, cascade: true });
};

module.exports = { up, down };
