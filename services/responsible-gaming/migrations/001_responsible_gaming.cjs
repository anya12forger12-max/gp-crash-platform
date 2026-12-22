// Exclusions, limits and attestations.
//
// The only *revocable* record here is a cooling_off. A permanent self_exclusion
// has ends_at NULL and nothing in the application may set it, so the constraint
// is expressed in the schema as well as the code: check_exclusion_endable.
const up = (pgm) => {
  pgm.createTable(
    "exclusions",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      exclusion_type: { type: "varchar(32)", notNull: true },
      reason: { type: "text" },
      starts_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      // NULL means permanent. Only cooling_off rows may carry a value.
      ends_at: { type: "timestamptz" },
      // "player" or an operator id: who set this is always recorded
      set_by: { type: "varchar(64)", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("exclusions", ["user_id", "starts_at"], { name: "exclusions_user_idx" });
  // a permanent self-exclusion is structural, so the database refuses to
  // invent an end date for one even if a future code path tries
  // The column is `exclusion_type`, not `type`: `type` is a keyword that needs
  // quoting inside a CHECK expression, and node-pg-migrate passes this string
  // through verbatim, so the collision turned into a syntax error. A descriptive
  // name removes the whole class of problem.
  // The object form, not a bare string: addConstraint's third argument is a
  // COLUMN definition, so a raw expression string is parsed as one and fails
  // with a syntax error. `{ check }` is how a table-level CHECK is expressed.
  pgm.addConstraint("exclusions", "check_exclusion_endable", {
    check: "exclusion_type <> 'self_exclusion' OR ends_at IS NULL",
  });

  pgm.createTable(
    "limits",
    {
      user_id: { type: "uuid", primaryKey: true },
      // NULL means "use the platform default", so a default change applies to
      // accounts that never chose a limit of their own
      deposit_limit: { type: "numeric(20,8)" },
      loss_limit: { type: "numeric(20,8)" },
      session_limit_minutes: { type: "integer" },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.addConstraint("limits", "check_limits_non_negative", {
    check: "COALESCE(deposit_limit, 0) >= 0 AND COALESCE(loss_limit, 0) >= 0",
  });

  pgm.createTable(
    "attestations",
    {
      user_id: { type: "uuid", primaryKey: true },
      age_status: { type: "varchar(16)", notNull: true, default: "unverified" },
      // an age BAND, not a date of birth: storing a DOB here would make this
      // service a holder of KYC data it has no business holding
      age_band: { type: "varchar(16)" },
      kyc_status: { type: "varchar(16)", notNull: true, default: "unverified" },
      kyc_reference: { type: "varchar(128)" },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
};

const down = (pgm) => {
  pgm.dropTable("attestations", { ifExists: true });
  pgm.dropTable("limits", { ifExists: true });
  pgm.dropTable("exclusions", { ifExists: true });
};

module.exports = { up, down };
