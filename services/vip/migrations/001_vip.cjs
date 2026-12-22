// 03_DATABASE.md — VIP tiers + per-user progress.
// Run with `--schema vip` (see package.json migrate script).
const up = (pgm) => {
  pgm.createTable(
    "vip_tiers",
    {
      id: { type: "serial", primaryKey: true },
      name: { type: "varchar(32)", notNull: true },
      level: { type: "integer", notNull: true, unique: true },
      min_wager: { type: "numeric(20,8)", notNull: true },
      rakeback_percent: { type: "numeric(5,2)", notNull: true, default: 0 },
      loyalty_coin_rate: { type: "numeric(5,2)", notNull: true, default: 0 },
    },
    { ifNotExists: true },
  );

  pgm.createTable(
    "vip_progress",
    {
      user_id: { type: "uuid", primaryKey: true },
      tier_id: { type: "integer", notNull: true, references: "vip_tiers(id)" },
      total_wagered: { type: "numeric(20,8)", notNull: true, default: 0 },
      rakeback_accrued: { type: "numeric(20,8)", notNull: true, default: 0 },
      // loyalty coins are credited on a rakeback CLAIM, not on accrual, so the
      // balance only moves when the player actually takes it
      loyalty_coins: { type: "numeric(20,8)", notNull: true, default: 0 },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("vip_progress", ["tier_id"], { name: "vip_progress_tier_idx" });

  // rakeback_claims keeps the claim idempotent under a double tap / retry
  pgm.createTable(
    "rakeback_claims",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      loyalty_coins: { type: "numeric(20,8)", notNull: true, default: 0 },
      wallet_idempotency_key: { type: "varchar(120)", notNull: true, unique: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("rakeback_claims", ["user_id", "created_at"], { name: "rakeback_claims_user_idx" });
};

const down = (pgm) => {
  pgm.dropTable("rakeback_claims", { ifExists: true });
  pgm.dropTable("vip_progress", { ifExists: true });
  pgm.dropTable("vip_tiers", { ifExists: true });
};

module.exports = { up, down };
