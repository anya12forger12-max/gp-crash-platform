// 03_DATABASE.md — OTA bundle registry.
// Run with `--schema ota` (see package.json migrate script).
const up = (pgm) => {
  // `min_native_version` is the gate the prompt's Phase 8 describes: a bundle is
  // only offered to a wrapper that is at least this version, otherwise the client
  // would install a bundle its native shell cannot run.
  pgm.createTable(
    "app_bundles",
    {
      id: { type: "serial", primaryKey: true },
      version: { type: "varchar(32)", notNull: true, unique: true },
      bundle_url: { type: "text", notNull: true },
      checksum: { type: "varchar(64)", notNull: true }, // SHA-256 of the zip
      min_native_version: { type: "varchar(32)", notNull: true },
      mandatory: { type: "boolean", notNull: true, default: false },
      active: { type: "boolean", notNull: true, default: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      activated_at: { type: "timestamptz" },
    },
    { ifNotExists: true },
  );
  // the "latest active" lookup the client makes on every launch
  pgm.createIndex("app_bundles", ["active", "min_native_version"], { name: "app_bundles_active_idx" });

  // Phase 8: "Only one active bundle per native-version range".
  //
  // This has to be a partial UNIQUE INDEX, not a table constraint: Postgres
  // rejects `ADD CONSTRAINT ... UNIQUE (col) WHERE cond` with a syntax error at
  // "WHERE". The predicate form is the supported way to say "at most one active
  // row per group", and it is the right shape here because a range is
  // identified by min_native_version -- two bundles for *different* ranges (1.0.0
  // and 1.2.0) may both be active, which a plain UNIQUE would forbid.
  //
  // The service also enforces this in application logic on activate(); this
  // index is the guard against two concurrent activations racing past that.
  pgm.sql(
    "CREATE UNIQUE INDEX IF NOT EXISTS app_bundles_single_active_per_native " +
      "ON app_bundles (min_native_version) WHERE active",
  );
};

const down = (pgm) => {
  pgm.dropTable("app_bundles", { ifExists: true });
};

module.exports = { up, down };
