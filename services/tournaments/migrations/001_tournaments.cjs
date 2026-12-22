// Tournament definitions, entries (the prize pool), standings, and prizes.
const up = (pgm) => {
  pgm.createTable(
    "tournaments",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      code: { type: "varchar(64)", notNull: true },
      name: { type: "varchar(128)", notNull: true },
      entry_fee: { type: "numeric(20,8)", notNull: true },
      // running total of entry fees actually collected; the source of truth for
      // what the prize pool is, not a configured number
      prize_pool: { type: "numeric(20,8)", notNull: true, default: 0 },
      max_entries: { type: "integer", notNull: true, default: 500 },
      // top-N share of the pool per place, descending. A ladder that does not
      // sum to 100% is normalised at settlement rather than rejected.
      payout_ladder: { type: "jsonb", notNull: true, default: "[]" },
      starts_at: { type: "timestamptz", notNull: true },
      ends_at: { type: "timestamptz", notNull: true },
      status: { type: "varchar(16)", notNull: true, default: "open" },
      settled_at: { type: "timestamptz" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("tournaments", "check_tournament_status", {
    check: "status IN ('open','running','finished','settled','cancelled')",
  });
  pgm.addConstraint("tournaments", "check_entry_fee_positive", { check: "entry_fee > 0" });
  pgm.addConstraint("tournaments", "check_prize_pool_non_negative", { check: "prize_pool >= 0" });
  pgm.addConstraint("tournaments", "check_ends_after_starts", { check: "ends_at > starts_at" });
  pgm.createIndex("tournaments", ["status", "starts_at"], { name: "tournaments_status_idx" });
  pgm.addConstraint("tournaments", "tournaments_code_unique", { unique: ["code"] });

  // Entries. The stake is DEBITED on entry and is what makes the pool real, so
  // there is no refund path in this table: a cancelled tournament is settled to
  // zero rather than refunded from here.
  pgm.createTable(
    "tournament_entries",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      tournament_id: { type: "uuid", notNull: true },
      user_id: { type: "uuid", notNull: true },
      stake: { type: "numeric(20,8)", notNull: true },
      winnings: { type: "numeric(20,8)", notNull: true, default: 0 },
      best_multiplier: { type: "numeric(10,2)", notNull: true, default: 0 },
      paid_out: { type: "boolean", notNull: true, default: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  // one entry per player per tournament
  pgm.addConstraint("tournament_entries", "tournament_entries_unique", {
    unique: ["tournament_id", "user_id"],
  });
  pgm.addConstraint("tournament_entries", "check_stake_positive", { check: "stake > 0" });
  pgm.addConstraint("tournament_entries", "check_winnings_non_negative", { check: "winnings >= 0" });
  pgm.createIndex("tournament_entries", ["tournament_id", "winnings"], { name: "tournament_entries_rank_idx" });

  // Prize ledger. One row per (tournament, user) is the settlement's own
  // idempotency: a retried settlement replays rather than pays again, and this
  // is independent of any wallet-side reference.
  pgm.createTable(
    "tournament_prizes",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      tournament_id: { type: "uuid", notNull: true },
      user_id: { type: "uuid", notNull: true },
      place: { type: "integer", notNull: true },
      amount: { type: "numeric(20,8)", notNull: true },
      // the wallet journal reference, so a payout cannot be repeated either side
      wallet_reference: { type: "varchar(120)" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("tournament_prizes", "tournament_prizes_unique", {
    unique: ["tournament_id", "user_id"],
  });
  pgm.addConstraint("tournament_prizes", "check_prize_non_negative", { check: "amount >= 0" });
  pgm.addConstraint("tournament_prizes", "check_place_positive", { check: "place >= 1" });
};

const down = (pgm) => {
  pgm.dropTable("tournament_prizes", { ifExists: true });
  pgm.dropTable("tournament_entries", { ifExists: true });
  pgm.dropTable("tournaments", { ifExists: true });
};

module.exports = { up, down };
