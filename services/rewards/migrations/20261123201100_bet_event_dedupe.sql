-- up migration
-- Rewards progress fed monetary milestone claims from at-least-once bet.settled
-- deliveries. Replaying one envelope incremented bets/wagered again, so a badge
-- or a payout could be unlocked by delivery count rather than play. The event id
-- and the progress update now commit in one transaction.
CREATE TABLE rewards_bet_events (
  event_id text PRIMARY KEY,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- down migration
DROP TABLE IF EXISTS rewards_bet_events;
