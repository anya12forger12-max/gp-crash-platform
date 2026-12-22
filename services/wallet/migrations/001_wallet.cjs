// 03_DATABASE.md — Wallet schema: wallets + wallet_transactions.
// Run with `--schema=wallet` (see package.json migrate script).
const up = (pgm) => {
  pgm.createTable("wallets", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true, unique: true },
    balance: { type: "numeric(20,8)", notNull: true, default: 0 },
    currency: { type: "varchar(8)", notNull: true, default: "INR" },
    version: { type: "integer", notNull: true, default: 0 },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("wallets", "wallets_balance_non_negative", { check: "balance >= 0" });

  pgm.createTable("wallet_transactions", {
    id: { type: "uuid", primaryKey: true },
    wallet_id: { type: "uuid", notNull: true, references: "wallets", onDelete: "CASCADE" },
    type: {
      type: "varchar(32)",
      notNull: true,
      check: "type IN ('deposit','withdrawal','withdrawal_reversal','bet','bet_refund','payout','rakeback','referral_commission','adjustment')",
    },
    amount: { type: "numeric(20,8)", notNull: true },
    balance_after: { type: "numeric(20,8)", notNull: true },
    reference_type: {
      type: "varchar(16)",
      check: "reference_type IN ('bet','payment','vip','referral','admin')",
    },
    reference_id: { type: "uuid" },
    idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("wallet_transactions", ["wallet_id", "created_at"]);
};

const down = (pgm) => {
  pgm.dropTable("wallet_transactions", { ifExists: true });
  pgm.dropTable("wallets", { ifExists: true });
};

module.exports = { up, down };