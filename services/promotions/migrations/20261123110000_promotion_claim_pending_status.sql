-- up migration
-- A claim is created before the wallet bonus leg so the wallet can use its id
-- as the journal idempotency reference. Until that leg succeeds the claim is
-- pending, not an active (payable) reward.
ALTER TABLE promotions.promotion_claims
  DROP CONSTRAINT promotion_claims_status_check;
ALTER TABLE promotions.promotion_claims
  ADD CONSTRAINT promotion_claims_status_check
  CHECK (status IN ('pending', 'active', 'completed', 'expired'));

-- down migration
ALTER TABLE promotions.promotion_claims
  DROP CONSTRAINT promotion_claims_status_check;
ALTER TABLE promotions.promotion_claims
  ADD CONSTRAINT promotion_claims_status_check
  CHECK (status IN ('active', 'completed', 'expired'));
