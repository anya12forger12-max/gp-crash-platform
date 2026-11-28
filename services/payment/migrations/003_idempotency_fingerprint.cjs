// A replayed Idempotency-Key must return the original payment only when the
// original payload is repeated. The fingerprint is written by the service;
// pre-existing rows are compared field-by-field as a backward-compatible
// fallback, so this migration does not need to rewrite historical data.
const up = (pgm) => {
  pgm.addColumn("payments", {
    idempotency_fingerprint: { type: "varchar(64)" },
  }, { ifNotExists: true });
};

const down = (pgm) => {
  pgm.dropColumn("payments", "idempotency_fingerprint", { ifExists: true });
};

module.exports = { up, down };
