// Route every wallet movement through the double-entry ledger, and give the
// ledger an opening position for every wallet that already holds a balance.
//
// ---- what was wrong ----
//
// Only the promotional-bonus route posted a journal. Deposits, bet debits,
// payouts, withdrawals, tournament entry fees and tournament prizes all updated
// `wallets.balance` through `applyMovement` and posted nothing, so the ledger
// saw a fraction of the money that moved and could not reconcile any of it.
//
// ---- the backfill ----
//
// `wallets.balance` was the source of truth before this point and the ledger
// starts empty, so without an opening position every existing balance would be a
// disagreement waiting to happen and the new movement path's cross-check would
// refuse the first transaction of every returning player.
//
// The opening entry is a real journal entry rather than a direct account write:
// each wallet's balance is credited to the player's USER_MAIN and debited from
// PLATFORM_REVENUE. That is the honest description of what the money is -- chips
// already in circulation, funded by the platform -- and it means the opening
// position is auditable rather than an unexplained number that appeared in an
// account row.
const up = async (pgm) => {
  // The journal reference is the caller's idempotency key, which is
  // varchar(128). Migration 003 widened the column to 120, which is narrower
  // than the keys it must hold, so a long-but-legal key would have failed at the
  // moment of movement rather than at migration time.
  await pgm.sql("ALTER TABLE wallet.journal_entries ALTER COLUMN reference_id TYPE varchar(200)");

  await pgm.sql(`
    INSERT INTO wallet.ledger_accounts (user_id, account_type, currency, balance, updated_at)
    SELECT NULL, 'PLATFORM_REVENUE', w.currency, 0, now()
      FROM wallet.wallets w GROUP BY w.currency
    ON CONFLICT (user_id, account_type, currency) DO NOTHING
  `);

  await pgm.sql(`
    INSERT INTO wallet.ledger_accounts (user_id, account_type, currency, balance, updated_at)
    SELECT w.user_id, 'USER_MAIN', w.currency, w.balance, now()
      FROM wallet.wallets w WHERE w.balance <> 0
    ON CONFLICT (user_id, account_type, currency) DO UPDATE
      SET balance = EXCLUDED.balance, updated_at = now()
  `);

  await pgm.sql(`
    INSERT INTO wallet.journal_entries (reference_type, reference_id, description, created_at)
    SELECT 'OPENING', 'opening:' || w.user_id::text,
           'opening position taken from the pre-ledger wallet balance', now()
      FROM wallet.wallets w WHERE w.balance <> 0
    ON CONFLICT (reference_type, reference_id) DO NOTHING
  `);

  // player side
  await pgm.sql(`
    INSERT INTO wallet.journal_lines (journal_entry_id, account_id, amount, created_at)
    SELECT je.id, la.id, w.balance, now()
      FROM wallet.wallets w
      JOIN wallet.journal_entries je
        ON je.reference_type = 'OPENING' AND je.reference_id = 'opening:' || w.user_id::text
      JOIN wallet.ledger_accounts la
        ON la.user_id = w.user_id AND la.account_type = 'USER_MAIN' AND la.currency = w.currency
     WHERE w.balance <> 0
  `);

  // contra side, aggregated per currency so the entry balances
  await pgm.sql(`
    INSERT INTO wallet.journal_lines (journal_entry_id, account_id, amount, created_at)
    SELECT je.id, la.id, -SUM(w.balance), now()
      FROM wallet.wallets w
      JOIN wallet.journal_entries je
        ON je.reference_type = 'OPENING' AND je.reference_id = 'opening:' || w.user_id::text
      JOIN wallet.ledger_accounts la
        ON la.user_id IS NULL AND la.account_type = 'PLATFORM_REVENUE' AND la.currency = w.currency
     WHERE w.balance <> 0
     GROUP BY je.id, la.id
  `);

  // apply the contra to the platform account, now that both sides exist. The
  // balance trigger is deferred, so the entry is only valid once committed.
  await pgm.sql(`
    UPDATE wallet.ledger_accounts la
       SET balance = la.balance + agg.total, updated_at = now()
      FROM (
        SELECT la2.id, SUM(w.balance) AS total
          FROM wallet.wallets w
          JOIN wallet.ledger_accounts la2
            ON la2.user_id IS NULL AND la2.account_type = 'PLATFORM_REVENUE' AND la2.currency = w.currency
         WHERE w.balance <> 0
         GROUP BY la2.id
      ) agg
     WHERE la.id = agg.id
  `);
};

const down = async () => {
  // The opening entries are genuine journal history, so undoing this means
  // deleting real accounting records. Reversing them would require a second set
  // of balanced entries that would themselves have to be reconciled.
  throw new Error(
    "005_ledger_opening is not reversible: it writes opening journal entries, and deleting them would destroy real accounting history",
  );
};

module.exports = { up, down };
