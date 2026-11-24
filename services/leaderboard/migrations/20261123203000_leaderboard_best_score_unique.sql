-- up migration
-- The score endpoint used to append one row per submission, so a replayed event
-- or a second lower result produced duplicate standings and could replace a
-- player's best score. One row per (user, game) with a conditional upsert makes
-- ingestion idempotent and keeps the best result. Fold any duplicates already
-- written by deployed instances into their best row before adding the key.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY user_id, game_type
           ORDER BY score DESC, created_at ASC, id ASC
         ) AS rn
  FROM leaderboard_entries
)
DELETE FROM leaderboard_entries e
USING ranked r
WHERE e.id = r.id AND r.rn > 1;

ALTER TABLE leaderboard_entries
  ADD CONSTRAINT leaderboard_entries_user_game_unique UNIQUE (user_id, game_type);

-- down migration
ALTER TABLE leaderboard_entries
  DROP CONSTRAINT IF EXISTS leaderboard_entries_user_game_unique;
