// Account closure anonymises users.username, but 001 created it NOT NULL.
// A deleted account therefore hit a constraint violation after its sessions
// had already been revoked, leaving the identity data in place. Multiple NULLs
// are allowed under the existing unique index, so dropping NOT NULL is enough.
const up = (pgm) => {
  pgm.alterColumn("users", "username", { notNull: false });
};

const down = (pgm) => {
  // Give anonymised rows a bounded tombstone before restoring the constraint;
  // substr keeps it inside varchar(20) and the closed prefix avoids colliding
  // with ordinary usernames.
  pgm.sql("UPDATE users SET username = 'closed-' || substr(id::text, 1, 12) WHERE username IS NULL");
  pgm.alterColumn("users", "username", { notNull: true });
};

module.exports = { up, down };
