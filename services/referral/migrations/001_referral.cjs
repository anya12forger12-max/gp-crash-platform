// 03_DATABASE.md — Refer & Earn schema.
// Run with `--schema referral` (see package.json migrate script).
const up = (pgm) => {
  pgm.createTable(
    "referral_codes",
    {
      user_id: { type: "uuid", primaryKey: true },
      code: { type: "varchar(16)", notNull: true, unique: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );

  // tier_level 1 = direct referrer, 2 = their referrer, ... (max depth capped
  // by REFERRAL_MAX_TIERS). `referred_id` is UNIQUE so a user can only ever be
  // referred once: 05_SERVICE_LOGIC.md "Mapping is permanent; never updated".
  pgm.createTable(
    "referral_relations",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      referrer_id: { type: "uuid", notNull: true },
      referred_id: { type: "uuid", notNull: true, unique: true },
      tier_level: { type: "integer", notNull: true },
      commission_percent: { type: "numeric(5,2)", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("referral_relations", ["referrer_id"], { name: "referral_relations_referrer_idx" });
  pgm.createIndex("referral_relations", ["referred_id"], { name: "referral_relations_referred_idx" });

  // UNIQUE(bet_id, referrer_id) makes commission crediting idempotent under the
  // event bus's at-least-once redelivery.
  pgm.createTable(
    "referral_commissions",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      referrer_id: { type: "uuid", notNull: true },
      referred_id: { type: "uuid", notNull: true },
      bet_id: { type: "uuid", notNull: true },
      round_id: { type: "uuid", notNull: true },
      tier_level: { type: "integer", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      credited: { type: "boolean", notNull: true, default: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("referral_commissions", "referral_commissions_unique", "UNIQUE (bet_id, referrer_id)");
  pgm.createIndex("referral_commissions", ["referrer_id", "created_at"], { name: "referral_commissions_referrer_idx" });
  pgm.createIndex("referral_commissions", ["credited"], { name: "referral_commissions_uncredited_idx" });
};

const down = (pgm) => {
  pgm.dropTable("referral_commissions", { ifExists: true });
  pgm.dropTable("referral_relations", { ifExists: true });
  pgm.dropTable("referral_codes", { ifExists: true });
};

module.exports = { up, down };
