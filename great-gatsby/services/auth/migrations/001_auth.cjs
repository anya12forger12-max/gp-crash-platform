const up = (pgm) => {
  pgm.createTable("users", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    username: { type: "varchar(32)", notNull: true, unique: true },
    email: { type: "varchar(255)", notNull: true, unique: true },
    password_hash: { type: "text", notNull: true },
    avatar_url: { type: "text" },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("refresh_tokens", {
    user_id: { type: "uuid", notNull: true, references: "users(id)", onDelete: "CASCADE" },
    token_hash: { type: "text", notNull: true },
    expires_at: { type: "timestamp with time zone", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("refresh_tokens", ["user_id"]);
};

const down = (pgm) => {
  pgm.dropTable("refresh_tokens", { ifExists: true, cascade: true });
  pgm.dropTable("users", { ifExists: true, cascade: true });
};

module.exports = { up, down };
