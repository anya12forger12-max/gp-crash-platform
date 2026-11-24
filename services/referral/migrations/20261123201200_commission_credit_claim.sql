-- up migration
-- The claim route and the 60-second batch both paid uncredited commissions but
-- used different wallet idempotency keys. A row could therefore be paid twice
-- if one path claimed it while the other was between credit and mark. Rows are
-- now claimed under a row lock, and the wallet key is stored with the claim so
-- an ambiguous retry replays the same payment instead of minting a second one.
ALTER TABLE referral_commissions ADD COLUMN IF NOT EXISTS credit_key varchar(128);
ALTER TABLE referral_commissions ADD COLUMN IF NOT EXISTS credit_claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS referral_commissions_credit_claim_idx
  ON referral_commissions (referrer_id, credited, credit_claimed_at);

-- down migration
DROP INDEX IF EXISTS referral_commissions_credit_claim_idx;
ALTER TABLE referral_commissions DROP COLUMN IF EXISTS credit_claimed_at;
ALTER TABLE referral_commissions DROP COLUMN IF EXISTS credit_key;
