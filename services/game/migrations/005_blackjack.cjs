// Blackjack is the first game with multi-step hand state. The `games` row makes
// it listable in the lobby and resolvable by the hand routes; the table is the
// authoritative state for a hand between requests (the deck itself is derived
// from the recorded seed commitment, so only the cards already dealt, the
// position in the shoe and the settlement need storing).
exports.up = (pgm) => {
  pgm.sql("INSERT INTO games (code, name) VALUES ('blackjack', 'Blackjack') ON CONFLICT (code) DO NOTHING;");

  pgm.createTable("blackjack_hands", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true },
    game_id: { type: "integer", notNull: true, references: "games(id)" },
    // every bet row needs a round; blackjack has no round lifecycle of its own,
    // so this points at the ledger round created on the first hand (see app.ts)
    round_id: { type: "uuid", notNull: true, references: "game_rounds(id)" },
    bet_id: { type: "uuid", notNull: true, references: "bets(id)" },
    amount: { type: "numeric(20,8)", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "player_turn" },
    player_cards: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    dealer_cards: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    deck_index: { type: "integer", notNull: true, default: 0 },
    result: { type: "varchar(16)" },
    multiplier: { type: "numeric(10,2)" },
    payout: { type: "numeric(20,8)", notNull: true, default: 0 },
    payout_delivered: { type: "boolean", notNull: true, default: false },
    // the fairness commitment the shoe is derived from; the same triple crash,
    // slot and roulette record per bet
    server_seed_id: { type: "uuid", notNull: true, references: "server_seeds(id)" },
    client_seed: { type: "varchar(64)", notNull: true },
    nonce: { type: "bigint", notNull: true },
    idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
    settled_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.addConstraint("blackjack_hands", "blackjack_hands_status_check", {
    check: "status IN ('player_turn', 'settled')",
  });
  pgm.addConstraint("blackjack_hands", "blackjack_hands_result_check", {
    check: "result IS NULL OR result IN ('won', 'lost', 'push')",
  });
  pgm.createIndex("blackjack_hands", ["user_id", "created_at"]);
};

exports.down = (pgm) => {
  pgm.dropTable("blackjack_hands");
  pgm.sql("DELETE FROM bets WHERE game_id IN (SELECT id FROM games WHERE code = 'blackjack');");
  pgm.sql("DELETE FROM game_rounds WHERE game_id IN (SELECT id FROM games WHERE code = 'blackjack');");
  pgm.sql("DELETE FROM games WHERE code = 'blackjack';");
};
