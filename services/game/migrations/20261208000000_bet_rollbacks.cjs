/**
 * Durable intent for refunding a stake that was debited but whose bet insert
 * failed. The record is written before wallet credit and retained if credit
 * cannot be delivered, so retries cannot lose or replay the refund.
 *
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.createTable("bet_rollbacks", {
    idempotency_key: { type: "varchar(128)", primaryKey: true },
    refund_key: { type: "varchar(128)", notNull: true },
    user_id: { type: "uuid", notNull: true },
    round_id: { type: "uuid", notNull: true, references: "game_rounds(id)" },
    amount: { type: "numeric(20,8)", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "pending" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    refunded_at: { type: "timestamptz" },
  });
  pgm.createIndex("bet_rollbacks", ["status", "created_at"]);
};

/**
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.down = (pgm) => {
  pgm.dropTable("bet_rollbacks");
};
