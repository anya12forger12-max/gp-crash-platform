-- up migration
-- Reconciliation claims a round with a short lease (status = 'settling') before
-- re-listing its bets. The lease timestamp lets a later leader recover a round
-- whose previous claimant died mid-sweep, without ever double-settling a bet
-- (every bet transition is itself conditional).
ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS reconcile_claim_at timestamptz;

-- down migration
ALTER TABLE game_rounds DROP COLUMN IF EXISTS reconcile_claim_at;
