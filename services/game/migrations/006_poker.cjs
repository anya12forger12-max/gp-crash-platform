// Multiplayer poker: the first game whose state is shared between players.
// One row holds one table -- seats, cards, whose turn it is -- as the output
// of the pure state machine in src/poker-table.ts, guarded by `version` so two
// concurrent requests cannot both write the state they computed from the same
// read. The deck itself is not stored: it is derived from the seed triple on
// the row (the same HMAC shoe blackjack uses), so only the state, the version
// and the settlement marker need persisting.
exports.up = (pgm) => {
  pgm.sql("INSERT INTO games (code, name) VALUES ('poker', 'Poker') ON CONFLICT (code) DO NOTHING;");

  pgm.createTable("poker_tables", {
    id: { type: "uuid", primaryKey: true },
    // TableState as JSON: seats, community cards, round, toAct, status,
    // handNo, result. Private by construction -- what leaves the service is
    // the per-viewer public view, never this column directly.
    state: { type: "jsonb", notNull: true },
    // optimistic-concurrency guard: every state write is
    // `WHERE version = <the version read>`, so exactly one of two concurrent
    // requests commits and the loser re-reads and recomputes
    version: { type: "integer", notNull: true, default: 0 },
    // the fairness commitment the hand's shoe derives from:
    // deriveDeck(server_seed, client_seed, nonce) with nonce = state.handNo
    server_seed_id: { type: "uuid", notNull: true, references: "server_seeds(id)" },
    client_seed: { type: "varchar(64)", notNull: true },
    nonce: { type: "bigint", notNull: true, default: 0 },
    // money per chip, captured at each startHand so config changes cannot
    // reprice a hand mid-play; every chip in a hand is worth this
    installment: { type: "numeric(20,8)", notNull: true, default: 0 },
    // set only once every bet of state.handNo has transitioned out of
    // `placed` -- the completion marker settlement retries against
    settled_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
};

exports.down = (pgm) => {
  pgm.dropTable("poker_tables");
  pgm.sql("DELETE FROM bets WHERE game_id IN (SELECT id FROM games WHERE code = 'poker');");
  pgm.sql("DELETE FROM game_rounds WHERE game_id IN (SELECT id FROM games WHERE code = 'poker');");
  pgm.sql("DELETE FROM games WHERE code = 'poker';");
};
