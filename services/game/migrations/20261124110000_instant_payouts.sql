-- up migration
-- An instant game decides the outcome in the placement request. If the wallet
-- credit fails after retries, the bet row alone cannot describe what is owed:
-- the wager itself is not stored, so the payout cannot be re-derived. Keep the
-- decided amount and its stable idempotency key durably until a replay pays it.
CREATE TABLE instant_payouts (
  bet_id uuid PRIMARY KEY REFERENCES bets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  game varchar(32) NOT NULL,
  amount numeric(20,8) NOT NULL,
  multiplier varchar(32) NOT NULL,
  idempotency_key varchar(128) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX instant_payouts_created_at_idx ON instant_payouts (created_at);

-- down migration
DROP TABLE instant_payouts;
