// Login by username/email/phone was ambiguous: email lookup was case-sensitive,
// phone formatting made the same number several distinct values, and any one
// identifier could collide with a DIFFERENT identifier column of another
// account. Normalise existing rows and add canonical unique indexes on top of
// the original per-column constraints. The application stores and queries the
// same canonical forms (see src/identity.ts), so the indexes close the gap for
// writes that bypass the service as well.
const PHONE_SQL = "regexp_replace(phone, '[^0-9]', '', 'g')";

const up = (pgm) => {
  pgm.sql("UPDATE users SET email = lower(btrim(email)) WHERE email IS NOT NULL");
  pgm.sql(`UPDATE users SET phone = ${PHONE_SQL} WHERE phone IS NOT NULL`);
  pgm.sql("CREATE UNIQUE INDEX users_email_canonical_uniq ON users (lower(email)) WHERE email IS NOT NULL");
  pgm.sql(`CREATE UNIQUE INDEX users_phone_canonical_uniq ON users (${PHONE_SQL}) WHERE phone IS NOT NULL`);
};

const down = (pgm) => {
  pgm.sql("DROP INDEX IF EXISTS users_phone_canonical_uniq");
  pgm.sql("DROP INDEX IF EXISTS users_email_canonical_uniq");
  // Stored values stay canonical: down only removes the constraints, because
  // restoring pre-normalisation spellings is not a reversible data migration.
};

module.exports = { up, down };
