// 03_DATABASE.md — Payment schema.
// Run with `--schema payment` (see package.json migrate script).
const up = (pgm) => {
  // status flow: pending -> confirmed -> awaiting_approval -> approved -> completed
  // (deposits stop at confirmed; withdrawals pass through review)
  pgm.createTable(
    "payments",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      direction: { type: "varchar(16)", notNull: true }, // deposit | withdrawal
      method: { type: "varchar(16)", notNull: true }, // crypto | fiat
      currency: { type: "varchar(16)", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      status: { type: "varchar(24)", notNull: true, default: "pending" },
      provider: { type: "varchar(32)", notNull: true },
      provider_ref: { type: "varchar(128)" },
      crypto_address: { type: "varchar(160)" },
      tx_hash: { type: "varchar(160)" },
      confirmations: { type: "integer", notNull: true, default: 0 },
      destination: { type: "jsonb" },
      reviewed_by: { type: "uuid" },
      idempotency_key: { type: "varchar(120)" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("payments", ["user_id", "created_at"], { name: "payments_user_idx" });
  pgm.createIndex("payments", ["status"], { name: "payments_status_idx" });
  // one payment per idempotency key: a retried request must not mint a second
  // deposit address or a second payout
  pgm.addConstraint("payments", "payments_idempotency_unique", "UNIQUE (idempotency_key)");

  // per-user derived address (BIP-44 index in a real deployment; here the index
  // is the deterministic count of that user's existing addresses)
  pgm.createTable(
    "crypto_addresses",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      coin: { type: "varchar(16)", notNull: true },
      network: { type: "varchar(16)", notNull: true },
      address: { type: "varchar(160)", notNull: true, unique: true },
      derivation_index: { type: "integer", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("crypto_addresses", ["user_id", "coin", "network"], { name: "crypto_addresses_user_idx" });

  // provider webhook dedupe: providers retry, and a replayed callback must not
  // credit a wallet twice
  pgm.createTable(
    "webhook_events",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      provider: { type: "varchar(32)", notNull: true },
      event_id: { type: "varchar(160)", notNull: true, unique: true },
      payload: { type: "jsonb", notNull: true },
      processed: { type: "boolean", notNull: true, default: false },
      received_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
};

const down = (pgm) => {
  pgm.dropTable("webhook_events", { ifExists: true });
  pgm.dropTable("crypto_addresses", { ifExists: true });
  pgm.dropTable("payments", { ifExists: true });
};

module.exports = { up, down };
