-- up migration
-- System accounts are stored with user_id NULL. A UNIQUE constraint treats NULLs
-- as distinct, so `ON CONFLICT (user_id, account_type, currency)` never fires for
-- them: every journal inserted another PLATFORM_REVENUE / ESCROW_LOCK /
-- AFFILIATE_POOL row, splitting the house balance across duplicates. Add the
-- partial unique index that the ledger's conflict target actually names, after
-- consolidating any duplicates already written by deployed instances.
--
-- The lowest uuid is the canonical row: it is stable across replays of this
-- migration and independent of insertion order.

-- 1. Move every duplicate's balance onto the canonical row. Dropping the others
--    without summing would make money that was really journalled disappear from
--    the house account.
UPDATE wallet.ledger_accounts a
   SET balance = canon.total, updated_at = now()
  FROM (
    SELECT d.account_type,
           d.currency,
           SUM(d.balance) AS total,
           (SELECT c.id
              FROM wallet.ledger_accounts c
             WHERE c.user_id IS NULL
               AND c.account_type = d.account_type
               AND c.currency = d.currency
             ORDER BY c.id
             LIMIT 1) AS canonical_id
      FROM wallet.ledger_accounts d
     WHERE d.user_id IS NULL
     GROUP BY d.account_type, d.currency
  ) canon
 WHERE a.id = canon.canonical_id;

-- 2. Repoint history to the canonical account before deleting the duplicates,
--    so past journals still name the account that now holds their money.
UPDATE wallet.journal_lines l
   SET account_id = canon.canonical_id
  FROM wallet.ledger_accounts dup
  JOIN (
    SELECT d.account_type,
           d.currency,
           SUM(d.balance) AS total,
           (SELECT c.id
              FROM wallet.ledger_accounts c
             WHERE c.user_id IS NULL
               AND c.account_type = d.account_type
               AND c.currency = d.currency
             ORDER BY c.id
             LIMIT 1) AS canonical_id
      FROM wallet.ledger_accounts d
     WHERE d.user_id IS NULL
     GROUP BY d.account_type, d.currency
  ) canon
    ON canon.account_type = dup.account_type
   AND canon.currency = dup.currency
 WHERE l.account_id = dup.id
   AND dup.user_id IS NULL
   AND dup.id <> canon.canonical_id;

-- 3. Delete the now-empty duplicates. The existing (user_id, account_type,
--    currency) constraint cannot do this: its NULL user_ids never conflict.
DELETE FROM wallet.ledger_accounts dup
 USING (
    SELECT d.account_type,
           d.currency,
           SUM(d.balance) AS total,
           (SELECT c.id
              FROM wallet.ledger_accounts c
             WHERE c.user_id IS NULL
               AND c.account_type = d.account_type
               AND c.currency = d.currency
             ORDER BY c.id
             LIMIT 1) AS canonical_id
      FROM wallet.ledger_accounts d
     WHERE d.user_id IS NULL
     GROUP BY d.account_type, d.currency
  ) canon
 WHERE dup.user_id IS NULL
   AND dup.account_type = canon.account_type
   AND dup.currency = canon.currency
   AND dup.id <> canon.canonical_id;

-- The inference target for
--   INSERT ... VALUES (NULL, $1, $2, 0)
--   ON CONFLICT (account_type, currency) WHERE user_id IS NULL ...
CREATE UNIQUE INDEX ledger_accounts_system_unique
  ON wallet.ledger_accounts (account_type, currency)
  WHERE user_id IS NULL;

-- down migration
-- Dropping the index restores the pre-fix schema (and its duplicate-account
-- behaviour). The consolidation above is deliberately not reversed: it merged
-- real balances and journal references, and there is no way to recover which
-- rows an old client had previously read.
DROP INDEX IF EXISTS wallet.ledger_accounts_system_unique;
