/**
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.createTable("games", {
    id: "SERIAL PRIMARY KEY",
    code: { type: "varchar(32)", notNull: true, unique: true },
    name: { type: "varchar(64)", notNull: true },
    enabled: { type: "boolean", notNull: true, default: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("server_seeds", {
    id: { type: "uuid", primaryKey: true },
    seed: { type: "varchar(128)", notNull: true },
    seed_hash: { type: "varchar(64)", notNull: true },
    revealed: { type: "boolean", notNull: true, default: false },
    revealed_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("user_seeds", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true },
    server_seed_id: { type: "uuid", notNull: true, references: "server_seeds(id)" },
    client_seed: { type: "varchar(64)", notNull: true },
    nonce: { type: "bigint", notNull: true, default: 0 },
    active: { type: "boolean", notNull: true, default: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("user_seeds", ["user_id", "server_seed_id"]);

  // Round seed pair (client_seed + nonce) is added beyond 03_DATABASE.md so the
  // provably-fair verify endpoint can recompute the crash point after the server
  // seed is revealed. See docs/DECISIONS.md.
  pgm.createTable("game_rounds", {
    id: { type: "uuid", primaryKey: true },
    game_id: { type: "integer", notNull: true, references: "games(id)" },
    round_number: { type: "bigint", notNull: true },
    server_seed_id: { type: "uuid", notNull: true, references: "server_seeds(id)" },
    seed_hash: { type: "varchar(64)", notNull: true },
    client_seed: { type: "varchar(64)", notNull: true },
    nonce: { type: "bigint", notNull: true },
    crash_point: { type: "numeric(10,2)", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "waiting" },
    started_at: { type: "timestamptz" },
    ended_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("game_rounds", ["game_id", "round_number"], { unique: true });

  pgm.createTable("bets", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true },
    round_id: { type: "uuid", notNull: true, references: "game_rounds(id)" },
    game_id: { type: "integer", notNull: true, references: "games(id)" },
    amount: { type: "numeric(20,8)", notNull: true },
    auto_cashout: { type: "numeric(10,2)" },
    cashout_multiplier: { type: "numeric(10,2)" },
    payout: { type: "numeric(20,8)", notNull: true, default: 0 },
    status: { type: "varchar(16)", notNull: true, default: "placed" },
    client_seed: { type: "varchar(64)", notNull: true },
    nonce: { type: "bigint", notNull: true },
    idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
    settled_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("bets", ["user_id", "created_at"]);
  pgm.createIndex("bets", ["round_id"]);

  pgm.createTable("platform_config", {
    key: { type: "varchar(64)", primaryKey: true },
    value: { type: "jsonb", notNull: true },
    updated_by: { type: "uuid" },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.sql("INSERT INTO games (code, name) VALUES ('crash', 'Crash');");
  pgm.sql(`INSERT INTO platform_config (key, value) VALUES
    ('min_bet', '1'),
    ('max_bet', '1000000'),
    ('max_payout', '1000000'),
    ('house_edge', '0.01'),
    ('betting_window_ms', '5000'),
    ('tick_interval_ms', '100');`);
};

exports.down = (pgm) => {
  pgm.dropTable("bets");
  pgm.dropTable("game_rounds");
  pgm.dropTable("user_seeds");
  pgm.dropTable("server_seeds");
  pgm.dropTable("games");
  pgm.dropTable("platform_config");
};