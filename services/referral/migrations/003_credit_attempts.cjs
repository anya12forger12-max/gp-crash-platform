/**
 * Durable payout attempts for referral commissions.
 *
 * The wallet idempotency key used to be derived from the rows that happened to
 * be uncredited at retry time. A crash between a successful wallet credit and
 * `markCredited` left those rows pending; one new commission changed the row
 * set, produced a new key, and the wallet paid the old commissions again.
 *
 * Persisting the exact commission ids, amount and key before the wallet call
 * makes every retry replay the same movement. At most one pending attempt per
 * referrer is allowed, so a claim and a timer tick cannot open two payouts.
 */
exports.up = (pgm) => {
  pgm.createTable(
    "referral_credit_attempts",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      referrer_id: { type: "uuid", notNull: true },
      idempotency_key: { type: "varchar(128)", notNull: true, unique: true },
      commission_ids: { type: "jsonb", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      status: {
        type: "varchar(16)",
        notNull: true,
        default: "pending",
        check: "status IN ('pending', 'settled')",
      },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      settled_at: { type: "timestamptz" },
    },
    { ifNotExists: true },
  );
  pgm.createIndex(
    "referral_credit_attempts",
    ["referrer_id"],
    {
      name: "referral_credit_attempts_one_pending_idx",
      unique: true,
      where: "status = 'pending'",
    },
  );
};

exports.down = (pgm) => {
  pgm.dropTable("referral_credit_attempts", { ifExists: true });
};
