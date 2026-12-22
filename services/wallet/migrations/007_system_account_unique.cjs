/**
 * PostgreSQL treats NULLs as distinct in a UNIQUE constraint, so the original
 * (user_id, account_type, currency) constraint never deduped system accounts
 * (user_id IS NULL). Every journal created another PLATFORM_REVENUE row.
 *
 * Consolidate the existing rows onto one account per (type, currency), keeping
 * the summed balance and repointing journal lines, then enforce the invariant
 * with a partial unique index.
 */
exports.up = async (pgm) => {
  const grouped = `
    WITH grouped AS (
      -- Postgres has no min(uuid); order through text and cast back.
      SELECT MIN(id::text)::uuid AS keep_id, account_type, currency, SUM(balance) AS total
      FROM wallet.ledger_accounts
      WHERE user_id IS NULL
      GROUP BY account_type, currency
    )
  `;

  // Repoint history before removing the duplicate account rows it references.
  await pgm.sql(`
    ${grouped}
    UPDATE wallet.journal_lines j
       SET account_id = g.keep_id
      FROM grouped g, wallet.ledger_accounts a
     WHERE a.id = j.account_id
       AND a.user_id IS NULL
       AND a.account_type = g.account_type
       AND a.currency = g.currency
       AND j.account_id <> g.keep_id
  `);

  await pgm.sql(`
    ${grouped}
    UPDATE wallet.ledger_accounts a
       SET balance = g.total, updated_at = now()
      FROM grouped g
     WHERE a.id = g.keep_id
  `);

  await pgm.sql(`
    ${grouped}
    DELETE FROM wallet.ledger_accounts a
     USING grouped g
     WHERE a.user_id IS NULL
       AND a.account_type = g.account_type
       AND a.currency = g.currency
       AND a.id <> g.keep_id
  `);

  pgm.sql(`
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_accounts_system_type_unique
      ON wallet.ledger_accounts (account_type, currency)
      WHERE user_id IS NULL
  `);
};

exports.down = (pgm) => {
  pgm.sql('DROP INDEX IF EXISTS wallet.ledger_accounts_system_type_unique');
};
