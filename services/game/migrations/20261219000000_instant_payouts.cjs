/**
 * Durable record of an instant-game payout that has been decided but not yet
 * confirmed by the wallet.
 *
 * The instant bet path writes this row before crediting the wallet and keeps it
 * if the credit cannot be delivered, so a retry can finish the payout instead
 * of either losing it or paying twice. Without the table every slot spin fails
 * with `relation "instant_payouts" does not exist` -- the repository code
 * referenced it, but no migration in this tree ever created it (the row only
 * existed in databases migrated from an older branch).
 *
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.createTable("instant_payouts", {
    bet_id: { type: "uuid", primaryKey: true, references: "bets(id)", onDelete: "CASCADE" },
    user_id: { type: "uuid", notNull: true },
    game: { type: "varchar(32)", notNull: true },
    amount: { type: "numeric(20,8)", notNull: true },
    multiplier: { type: "varchar(32)", notNull: true },
    idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("instant_payouts", ["created_at"]);
};

/**
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.down = (pgm) => {
  pgm.dropTable("instant_payouts");
};
