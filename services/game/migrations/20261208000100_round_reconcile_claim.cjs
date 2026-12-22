/**
 * Lease timestamp for transient `settling` round reconciliation. The runtime
 * uses it to reclaim a reconciliation claim after a leader crashes.
 *
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.addColumn("game_rounds", { reconcile_claim_at: { type: "timestamptz" } });
};

/**
 * @param {import("node-pg-migrate").MigrationBuilder} pgm
 */
exports.down = (pgm) => {
  pgm.dropColumn("game_rounds", "reconcile_claim_at");
};
