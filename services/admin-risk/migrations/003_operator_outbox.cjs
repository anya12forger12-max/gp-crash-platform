/**
 * Opt-in provider→operator settlement outbox (17_OPERATOR_INTEGRATION.md).
 *
 * Rows are written only after the authoritative wallet/game transaction
 * commits, and only while OPERATOR_INTEGRATION_ENABLED=true. The operator is
 * notified, never trusted to move a balance. Amounts stay NUMERIC(20,8) and
 * are serialised as canonical 8dp strings at the HTTP boundary.
 */

exports.up = (pgm) => {
  pgm.createTable(
    { schema: "admin", name: "operator_outbox" },
    {
      id: { type: "uuid", primaryKey: true },
      bet_id: { type: "uuid", notNull: true },
      round_id: { type: "uuid", notNull: true },
      user_id: { type: "uuid", notNull: true },
      type: {
        type: "varchar(16)",
        notNull: true,
        check: "type IN ('debit','credit','rollback')",
      },
      amount: { type: "numeric(20,8)", notNull: true },
      payload: { type: "jsonb", notNull: true },
      idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
      status: {
        type: "varchar(16)",
        notNull: true,
        default: "pending",
        check: "status IN ('pending','delivered','dead')",
      },
      attempts: { type: "integer", notNull: true, default: 0 },
      next_attempt_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      last_error: { type: "text", notNull: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Signed settlement notifications to the operator; internal wallet remains authoritative" },
  );

  pgm.createIndex({ schema: "admin", name: "operator_outbox" }, ["status", "next_attempt_at"]);
  pgm.createIndex({ schema: "admin", name: "operator_outbox" }, ["bet_id", "created_at"]);
};

exports.down = (pgm) => {
  pgm.dropTable({ schema: "admin", name: "operator_outbox" });
};
