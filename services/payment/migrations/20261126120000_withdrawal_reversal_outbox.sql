-- up migration
-- A provider failure after the wallet debit used to reverse the balance on a
-- best-effort HTTP call and immediately mark the payment `failed`. If Wallet was
-- down, the player lost funds and no record remained to retry. Reversal work is
-- now durable: the row below is written in the same request as the failure and
-- a worker retries it with the same idempotency key until Wallet confirms.
CREATE TABLE IF NOT EXISTS withdrawal_reversal_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL,
  user_id UUID NOT NULL,
  amount NUMERIC(20,8) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error VARCHAR(512),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS withdrawal_reversal_outbox_due_idx
  ON withdrawal_reversal_outbox (status, next_attempt_at);

-- down migration
DROP TABLE IF EXISTS withdrawal_reversal_outbox;
