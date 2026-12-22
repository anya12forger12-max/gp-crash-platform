// One currency for a player's internal balances: COIN.
//
// ---- what was wrong ----
//
// `ledger.ts` creates a player's ledger accounts using the currency on their **wallet
// row**, and `wallets.currency` defaulted to `'INR'`. Every balance read, on the other
// hand, filtered `WHERE currency = 'COIN'` -- the `ledger_accounts` column default, the
// `balancesForUser` default, and the literal the balances endpoint returned.
//
// Write and read therefore disagreed, and because the two denominations never matched,
// `balancesForUser` returned **zeros** for money that had demonstrably arrived:
//
//   wallet_transactions    1 row
//   wallets.balance        250.00000000
//   ledger_accounts        USER_MAIN 250.00000000   (currency INR)
//   GET /internal/wallet/balances/:userId   0
//
// So a deposit landed, was recorded in the journal, and the wallet's own balance endpoint
// told the player they had nothing -- on a real-money path, with no error anywhere.
//
// Nothing caught it because every money assertion in the suite read the denormalised
// `wallets.balance` column. Not one called the ledger read path. The promotional-bonus
// route escaped by accident: it posted its journal with an explicit `'COIN'` default, so
// *that* path was internally consistent while every deposit was not.
//
// ---- what this does ----
//
// INR is the **fiat payment** currency (it stays that way on the `payments` table); COIN
// is the platform's **internal credits** currency. Three independent defaults already said
// COIN, and the INR on `wallets` was the outlier -- so this aligns the outlier rather than
// overturning the three.
//
// Every row is migrated, not just the column default. A default change alone would fix new
// wallets while every existing player kept reading as zero, which is the same defect with
// a narrower blast radius. The journal tables move with the wallet so no account is left
// stranded in the old denomination: an account the reader can no longer reach is exactly
// the failure being fixed.
//
// A wallet row whose ledger accounts are already COIN is left alone.

const up = async (pgm) => {
  // Align every row, not just the column default. A default change alone would fix new
  // wallets while every existing player kept reading as zero -- the same defect with a
  // narrower blast radius.
  //
  // Order matters only in that these are separate statements over two tables; there is no
  // constraint tying them together, so nothing to sequence against. `ledger_accounts` is
  // keyed by `user_id` (nullable, for system accounts such as PLATFORM_REVENUE) and has no
  // wallet_id, so it is aligned directly.
  await pgm.sql(`UPDATE wallet.wallets SET currency = 'COIN' WHERE currency <> 'COIN'`);

  // 002 backfilled every account in the wallet row's currency (historically INR),
  // while bonus credits post a separate COIN account. A player can therefore own
  // both (USER_BONUS, INR) and (USER_BONUS, COIN). Renaming the legacy currency in
  // place collides with the unique (user_id, account_type, currency) constraint.
  // Fold the legacy account into the COIN one first, moving its journal lines so
  // no history is orphaned.
  await pgm.sql(`
    DO $$
    DECLARE
      dup RECORD;
    BEGIN
      FOR dup IN
        SELECT legacy.id AS legacy_id, coin.id AS coin_id, legacy.balance AS balance
          FROM wallet.ledger_accounts legacy
          JOIN wallet.ledger_accounts coin
            ON coin.user_id IS NOT DISTINCT FROM legacy.user_id
           AND coin.account_type = legacy.account_type
           AND coin.currency = 'COIN'
         WHERE legacy.currency <> 'COIN'
      LOOP
        UPDATE wallet.ledger_accounts
           SET balance = balance + dup.balance, updated_at = now()
         WHERE id = dup.coin_id;
        UPDATE wallet.journal_lines
           SET account_id = dup.coin_id
         WHERE account_id = dup.legacy_id;
        DELETE FROM wallet.ledger_accounts
         WHERE id = dup.legacy_id;
      END LOOP;
    END
    $$;
  `);
  await pgm.sql(`UPDATE wallet.ledger_accounts SET currency = 'COIN' WHERE currency <> 'COIN'`);

  // and the defaults, so rows created from here on agree
  await pgm.sql(`ALTER TABLE wallet.wallets ALTER COLUMN currency SET DEFAULT 'COIN'`);
  await pgm.sql(`ALTER TABLE wallet.ledger_accounts ALTER COLUMN currency SET DEFAULT 'COIN'`);
};

const down = async () => {
  // Restoring the INR default would re-create the defect this migration exists to fix:
  // balances would again be written in one denomination and read in another, and a
  // player's money would report as zero. The rows are left as they are deliberately --
  // putting them back would break the readers again rather than undo a change.
  throw new Error(
    "006_currency_coin is not reversible: restoring the INR default would restore the write/read currency mismatch that made balances read as zero",
  );
};

module.exports = { up, down };