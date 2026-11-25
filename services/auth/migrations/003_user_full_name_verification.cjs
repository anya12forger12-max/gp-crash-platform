// 03_DATABASE.md — the premium sign-up flow asks for a real name in addition
// to the public username. It is nullable so existing accounts and older clients
// are unaffected: only the web onboarding form writes it.
const up = (pgm) => {
  pgm.addColumn(
    "users",
    {
      full_name: { type: "varchar(80)" },
    },
    { ifNotExists: true },
  );

  // Phase 6 verification state. Nullable: existing accounts stay valid and
  // clients that never verify are unaffected (the column is advisory until a
  // deployment enables the delivery adapter).
  pgm.addColumn(
    "users",
    {
      email_verified_at: { type: "timestamptz" },
    },
    { ifNotExists: true },
  );
};

const down = (pgm) => {
  pgm.dropColumn("users", "email_verified_at", { ifExists: true });
  pgm.dropColumn("users", "full_name", { ifExists: true });
};

module.exports = { up, down };
