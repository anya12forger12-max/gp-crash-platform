// Scope the non-negative balance rule to player accounts.
//
// `check_ledger_balance_non_negative` was `balance >= 0` on every row, which is
// correct for a player's own balance and impossible for a contra account.
//
// Paying a promotional bonus posts two lines that must balance:
//
//   USER_BONUS          +10
//   PLATFORM_REVENUE    -10
//
// The second line drives the platform's equity account negative -- and *that is
// what a contra account is*. Under a blanket non-negative rule the credit
// aborted with "new row for relation ledger_accounts violates check constraint",
// so the whole rewards programme could never pay anybody and every tournament
// prize payout would have failed the same way. The integration suite found it by
// paying a real bonus through the real ledger.
//
// The invariant that actually matters is about players: a player's withdrawable
// and bonus balances are liabilities and must never go negative, which is what
// stops a debit exceeding what they hold. System accounts are the balancing side
// of the entry and are free to be negative. So the constraint now says exactly
// that, and says nothing about the accounts it has no opinion on.
const up = (pgm) => {
  pgm.dropConstraint("ledger_accounts", "check_ledger_balance_non_negative");
  pgm.addConstraint("ledger_accounts", "check_player_balance_non_negative", {
    // user_id IS NOT NULL => this is a player account => its balance is a
    // liability and cannot go below zero. user_id IS NULL => a system account,
    // which is the contra side and is expected to be able to go negative.
    check: "user_id IS NULL OR balance >= 0",
  });
};

const down = (pgm) => {
  // Restoring the blanket rule is only safe if no system account currently holds
  // a negative balance, which a real ledger will. Failing loudly beats silently
  // bricking the ability to post.
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM ledger_accounts WHERE user_id IS NULL AND balance < 0) THEN
        RAISE EXCEPTION
          'cannot restore the blanket non-negative rule: a system account holds a negative balance';
      END IF;
    END $$;
  `);
  pgm.dropConstraint("ledger_accounts", "check_player_balance_non_negative");
  pgm.addConstraint("ledger_accounts", "check_ledger_balance_non_negative", { check: "balance >= 0" });
};

module.exports = { up, down };
