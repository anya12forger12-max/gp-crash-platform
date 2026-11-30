-- up migration
-- Durable erasure marker for GDPR right-to-erasure. Financial ledger rows are
-- retained for audit/compliance, but the wallet must be closed so no further
-- money moves for the erased account.
ALTER TABLE wallet.wallets
  ADD COLUMN IF NOT EXISTS erased_at TIMESTAMPTZ;

-- down migration
-- Removing the marker reopens erased wallets; only safe before any erasure ran.
ALTER TABLE wallet.wallets
  DROP COLUMN IF EXISTS erased_at;
