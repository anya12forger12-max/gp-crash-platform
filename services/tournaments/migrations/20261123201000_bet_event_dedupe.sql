-- up migration
-- The event bus is at-least-once and the game outbox republishes settlements.
-- recordPlay used to add winnings on every delivery, so a replay could change a
-- standing and pay a prize for play that never happened. The event id and the
-- standing update now commit in one transaction.
CREATE TABLE tournament_bet_events (
  event_id text PRIMARY KEY,
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tournament_bet_events_tournament_idx ON tournament_bet_events (tournament_id);

-- down migration
DROP INDEX IF EXISTS tournament_bet_events_tournament_idx;
DROP TABLE IF EXISTS tournament_bet_events;
