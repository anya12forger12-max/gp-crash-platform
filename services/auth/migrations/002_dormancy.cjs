// Dormancy tracking: add last_activity_at column.
const up = (pgm) => {
  pgm.addColumn("users", {
    last_activity_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    dormant_at: { type: "timestamptz" },
  }, { ifNotExists: true });
};

const down = (pgm) => {
  pgm.dropColumn("users", ["last_activity_at", "dormant_at"], { ifExists: true });
};

module.exports = { up, down };
