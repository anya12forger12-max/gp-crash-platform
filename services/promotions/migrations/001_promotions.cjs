// Promotion catalogue and per-player claims.
//
// Money is NUMERIC(20,8) and every conversion stays in decimal.js in the
// service; no float ever reaches a balance. The unique (user_id, promotion_id)
// constraint is the real idempotency boundary: the service checks for an
// existing claim first, but two concurrent taps can both pass that check and
// only the database can settle the race. Without it a single promotion could
// credit the same wallet twice.
exports.up = (pgm) => {
  pgm.createSchema("promotions", { ifNotExists: true });

  pgm.createTable(
    { schema: "promotions", name: "promotions" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      code: { type: "varchar(64)", notNull: true },
      type: { type: "varchar(24)", notNull: true },
      title: { type: "varchar(120)", notNull: true },
      description: { type: "text", notNull: true, default: "" },
      bonus_amount: { type: "numeric(20,8)", notNull: true },
      wagering_requirement: { type: "numeric(10,2)", notNull: true, default: 0 },
      max_claims: { type: "integer", notNull: true },
      claims_count: { type: "integer", notNull: true, default: 0 },
      starts_at: { type: "timestamptz", notNull: true },
      expires_at: { type: "timestamptz", notNull: true },
      active: { type: "boolean", notNull: true, default: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Promotion definitions. A bonus creates a wallet liability." },
  );
  pgm.addConstraint({ schema: "promotions", name: "promotions" }, "promotions_code_unique", {
    unique: ["code"],
  });
  pgm.addConstraint({ schema: "promotions", name: "promotions" }, "promotions_type_check", {
    check: "type IN ('deposit_bonus','free_bet','cashback')",
  });
  pgm.addConstraint({ schema: "promotions", name: "promotions" }, "promotions_bonus_positive", {
    check: "bonus_amount > 0",
  });
  pgm.addConstraint({ schema: "promotions", name: "promotions" }, "promotions_max_claims_positive", {
    check: "max_claims > 0 AND claims_count >= 0",
  });
  pgm.addConstraint({ schema: "promotions", name: "promotions" }, "promotions_window_valid", {
    check: "expires_at > starts_at",
  });
  pgm.createIndex({ schema: "promotions", name: "promotions" }, ["active", "starts_at", "expires_at"], {
    name: "promotions_active_window_idx",
  });

  pgm.createTable(
    { schema: "promotions", name: "promotion_claims" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      promotion_id: {
        type: "uuid",
        notNull: true,
        references: { schema: "promotions", name: "promotions" },
        onDelete: "CASCADE",
      },
      user_id: { type: "uuid", notNull: true },
      claimed_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      bonus_amount: { type: "numeric(20,8)", notNull: true },
      wagering_progress: { type: "numeric(20,8)", notNull: true, default: 0 },
      wagering_target: { type: "numeric(20,8)", notNull: true, default: 0 },
      status: { type: "varchar(16)", notNull: true, default: "active" },
    },
    { comment: "One claim per player and promotion. Never seeded by hand." },
  );
  pgm.addConstraint({ schema: "promotions", name: "promotion_claims" }, "promotion_claims_unique", {
    unique: ["user_id", "promotion_id"],
  });
  pgm.addConstraint({ schema: "promotions", name: "promotion_claims" }, "promotion_claims_status_check", {
    check: "status IN ('active','completed','expired')",
  });
  pgm.createIndex({ schema: "promotions", name: "promotion_claims" }, ["user_id", "claimed_at"], {
    name: "promotion_claims_user_idx",
  });

  // No promotional rows are seeded. A bonus is money owed by the operator, so
  // launching a catalogue is an explicit admin decision, not a side effect of
  // running migrations (the same rule the rewards service uses).
};

exports.down = (pgm) => {
  pgm.dropTable({ schema: "promotions", name: "promotion_claims" }, { ifExists: true });
  pgm.dropTable({ schema: "promotions", name: "promotions" }, { ifExists: true });
};
