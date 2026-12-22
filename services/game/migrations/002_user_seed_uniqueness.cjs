// One user-seed row per (player, server seed), enforced by the database.
//
// ---- what was wrong ----
//
// `user_seeds` had a *non-unique* index on (user_id, server_seed_id) and the
// repository did a check-then-insert, so concurrent requests all saw "none
// exists" and all inserted. Six concurrent calls produced six rows for one
// player and one server seed.
//
// The user-seed row is the player's half of the fairness commitment: it records
// which client seed and nonce were in play for a given server seed, and that is
// what makes a past bet verifiable after the server seed is revealed. If the row
// is fragmented across several copies, "which client seed did this player use?"
// has six answers and a dispute cannot be settled. It also makes
// `getUserSeed`, which reads one row, non-deterministic.
//
// This was found by racing the repository against a real database; against the
// in-memory fake it could not happen, because the fake is a Map keyed by a
// single id and therefore structurally incapable of duplicating a row.
const up = async (pgm) => {
  // Deduplicate first, because a unique index cannot be built over duplicates
  // and silently failing to install it would leave the table unprotected while
  // the migration reported success.
  //
  // The row to keep is the one that is active, then the most recently created.
  // The discarded rows are the duplicates the race created; the survivor is the
  // one a reader would have been served before the fix. `user_seeds` has no
  // updated_at column -- it has active and created_at -- so the tie-break uses
  // those and nothing else.
  await pgm.sql(`
    DELETE FROM user_seeds a
     USING user_seeds b
     WHERE a.user_id = b.user_id
       AND a.server_seed_id = b.server_seed_id
       AND a.id <> b.id
       AND (a.active, a.created_at) < (b.active, b.created_at)
  `);
  // Any tie left after that is an exact duplicate; keep the lowest id.
  await pgm.sql(`
    DELETE FROM user_seeds a
     USING user_seeds b
     WHERE a.user_id = b.user_id
       AND a.server_seed_id = b.server_seed_id
       AND a.id > b.id
  `);

  // The original index was created without a name, so node-pg-migrate generated
  // one. Dropping it by a guessed name fails, and a migration that cannot drop
  // the index it means to replace would leave a redundant non-unique index
  // sitting next to the unique one -- so it is found by its definition instead.
  await pgm.sql(`
    DO $$
    DECLARE idx text;
    BEGIN
      SELECT indexname::text INTO idx
        FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'user_seeds'
         AND indexdef NOT LIKE '%UNIQUE%'
         AND indexdef LIKE '%(user_id, server_seed_id)%'
       LIMIT 1;
      IF idx IS NOT NULL THEN
        EXECUTE format('DROP INDEX IF EXISTS %I', idx);
      END IF;
    END $$;
  `);
  await pgm.createIndex("user_seeds", ["user_id", "server_seed_id"], {
    name: "user_seeds_user_seed_unique",
    unique: true,
  });
};

const down = async (pgm) => {
  await pgm.dropIndex("user_seeds", "user_seeds_user_seed_unique");
  await pgm.createIndex("user_seeds", ["user_id", "server_seed_id"]);
};


module.exports = { up, down };
