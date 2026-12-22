/**
 * Recorded consent to the Terms and Privacy Policy.
 *
 * Append-only on purpose: each acceptance is evidence of what the player
 * agreed to and when, so a later re-acceptance must not overwrite the earlier
 * row. `terms_version`/`privacy_version` identify the text that was accepted
 * (see TERMS_VERSION/PRIVACY_VERSION in @gp/shared-types); the latest row by
 * `accepted_at` is the account's current status.
 *
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.createTable(
    "user_consents",
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true, references: "users(id)", onDelete: "CASCADE" },
      terms_version: { type: "varchar(32)", notNull: true },
      privacy_version: { type: "varchar(32)", notNull: true },
      accepted_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true },
  );
  pgm.createIndex("user_consents", ["user_id", "accepted_at"], { name: "user_consents_user_idx" });
};

/**
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.down = (pgm) => {
  pgm.dropTable("user_consents");
};
