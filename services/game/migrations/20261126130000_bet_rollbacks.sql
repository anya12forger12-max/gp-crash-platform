-- up migration
-- A bet whose wallet debit committed but whose insert was refused (closed
-- window, unique-key race, or a real insert error) is a terminal outcome. The
-- row is written before the refund so a crash cannot leave a held stake with no
-- durable record, and a same-key retry cannot replay the spent debit into a new
-- round and receive a free bet.
CREATE TABLE IF NOT EXISTS bet_rollbacks (
  idempotency_key text PRIMARY KEY,
  refund_key text NOT NULL UNIQUE,
  user_id uuid NOT NULL,
  round_id uuid NOT NULL,
  amount NUMERIC(20, 8) NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz
);

CREATE INDEX IF NOT EXISTS bet_rollbacks_pending_created_idx
  ON bet_rollbacks (status, created_at);

-- down migration
DROP INDEX IF EXISTS bet_rollbacks_pending_created_idx;
DROP TABLE IF EXISTS bet_rollbacks;
