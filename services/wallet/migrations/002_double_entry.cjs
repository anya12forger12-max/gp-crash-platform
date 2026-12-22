// Double-entry ledger, per OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md §C.
//
// The previous model was a single `wallets.balance` column. That cannot express
// a promotional bonus as distinct from withdrawable funds, which is the whole
// point of the `USER_BONUS` liability account: a bonus credited to the main
// balance is withdrawable, and would therefore be a loophole around the deposit
// limits the responsible-gaming service enforces.
//
//   USER_MAIN          the player's withdrawable balance
//   USER_BONUS         promotional credit, non-withdrawable, cleared on wagering
//   ESCROW_LOCK        coins locked in a P2P trade
//   PLATFORM_REVENUE   equity, the house's own account
//   AFFILIATE_POOL     unclaimed referral commissions
//
// Two invariants are enforced by the DATABASE, not only by application code:
//   1. balances never go negative
//   2. every journal entry balances exactly (sum of lines == 0)
//
// A trigger enforces (2) rather than trusting a unit test to catch it, because a
// journal that does not balance is precisely the defect an audit exists to find.
const up = (pgm) => {
  pgm.createTable(
    "ledger_accounts",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      // NULL for system accounts such as PLATFORM_REVENUE
      user_id: { type: "uuid" },
      account_type: { type: "varchar(30)", notNull: true },
      currency: { type: "varchar(10)", notNull: true, default: "COIN" },
      balance: { type: "numeric(20,8)", notNull: true, default: 0 },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  // one account of each type per user: a second USER_MAIN is a bug that would
  // make a balance query return two rows
  pgm.addConstraint("ledger_accounts", "ledger_accounts_user_type_unique", {
    unique: ["user_id", "account_type", "currency"],
  });
  pgm.addConstraint("ledger_accounts", "check_ledger_balance_non_negative", {
    check: "balance >= 0",
  });
  // the enum the prompt specifies, enforced rather than merely documented
  pgm.addConstraint("ledger_accounts", "check_account_type", {
    check:
      "account_type IN ('USER_MAIN','USER_BONUS','ESCROW_LOCK','PLATFORM_REVENUE','AFFILIATE_POOL')",
  });
  pgm.createIndex("ledger_accounts", ["user_id", "account_type"], { name: "ledger_accounts_user_idx" });

  pgm.createTable(
    "journal_entries",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      reference_type: { type: "varchar(30)", notNull: true },
      reference_id: { type: "uuid", notNull: true },
      description: { type: "text" },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  // a reference must not be journalled twice: this is the ledger's own
  // idempotency, independent of the caller's key
  pgm.addConstraint("journal_entries", "journal_entries_reference_unique", {
    unique: ["reference_type", "reference_id"],
  });

  pgm.createTable(
    "journal_lines",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      journal_entry_id: { type: "uuid", notNull: true },
      account_id: { type: "uuid", notNull: true },
      // positive credits the account, negative debits it
      amount: { type: "numeric(20,8)", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("journal_lines", ["journal_entry_id"], { name: "journal_lines_entry_idx" });
  pgm.createIndex("journal_lines", ["account_id"], { name: "journal_lines_account_idx" });
  pgm.addConstraint("journal_lines", "check_line_amount_not_zero", { check: "amount <> 0" });

  // Invariant: a journal entry's lines must sum to zero. Implemented as a
  // deferred constraint trigger so it can be checked once every line of an entry
  // has been written, rather than per-insert.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION wallet_assert_journal_balanced() RETURNS trigger AS $$
    DECLARE
      total NUMERIC(20,8);
    BEGIN
      SELECT COALESCE(SUM(amount), 0) INTO total
        FROM wallet.journal_lines WHERE journal_entry_id = NEW.journal_entry_id;
      IF total <> 0 THEN
        RAISE EXCEPTION 'journal entry % does not balance: lines sum to %', NEW.journal_entry_id, total;
      END IF;
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql;
  `);
  pgm.sql(`
    CREATE CONSTRAINT TRIGGER journal_must_balance
    AFTER INSERT ON wallet.journal_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION wallet_assert_journal_balanced();
  `);

  // Backfill: move each existing single balance into a USER_MAIN account, and
  // open empty USER_BONUS and ESCROW_LOCK accounts alongside it. Without this a
  // migrated deployment would show players at a zero balance.
  pgm.sql(`
    INSERT INTO wallet.ledger_accounts (user_id, account_type, currency, balance)
    SELECT w.user_id, 'USER_MAIN', w.currency, w.balance FROM wallet.wallets w
    ON CONFLICT (user_id, account_type, currency) DO NOTHING;
  `);
  pgm.sql(`
    INSERT INTO wallet.ledger_accounts (user_id, account_type, currency, balance)
    SELECT w.user_id, t.account_type, w.currency, 0
      FROM wallet.wallets w
      CROSS JOIN (VALUES ('USER_BONUS'), ('ESCROW_LOCK')) AS t(account_type)
    ON CONFLICT (user_id, account_type, currency) DO NOTHING;
  `);
  // the platform's own equity account
  pgm.sql(`
    INSERT INTO wallet.ledger_accounts (user_id, account_type, currency, balance)
    VALUES (NULL, 'PLATFORM_REVENUE', 'COIN', 0)
    ON CONFLICT (user_id, account_type, currency) DO NOTHING;
  `);
};

const down = (pgm) => {
  pgm.sql("DROP TRIGGER IF EXISTS journal_must_balance ON wallet.journal_lines;");
  pgm.sql("DROP FUNCTION IF EXISTS wallet_assert_journal_balanced();");
  pgm.dropTable("journal_lines", { ifExists: true, cascade: true });
  pgm.dropTable("journal_entries", { ifExists: true, cascade: true });
  pgm.dropTable("ledger_accounts", { ifExists: true, cascade: true });
};

module.exports = { up, down };
