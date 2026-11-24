-- up migration
-- Right-to-erasure must not undo a permanent self-exclusion. Keep the minimum
-- control state (type/start/end plus a tokenised key) and erase every free-text
-- field and the original identifier. A unique partial index makes the token
-- non-reusable for two erasures of the same account.
ALTER TABLE responsible_gaming.exclusions ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE responsible_gaming.exclusions ADD COLUMN erased_user_key text;

CREATE UNIQUE INDEX exclusions_erased_user_key_idx
  ON responsible_gaming.exclusions (erased_user_key)
  WHERE erased_user_key IS NOT NULL;

-- down migration
-- Rolling this back discards suppression rows: the original user ids were
-- deliberately destroyed and cannot be restored from the token.
DELETE FROM responsible_gaming.exclusions WHERE erased_user_key IS NOT NULL;

DROP INDEX IF EXISTS responsible_gaming.exclusions_erased_user_key_idx;

ALTER TABLE responsible_gaming.exclusions DROP COLUMN erased_user_key;

ALTER TABLE responsible_gaming.exclusions ALTER COLUMN user_id SET NOT NULL;
