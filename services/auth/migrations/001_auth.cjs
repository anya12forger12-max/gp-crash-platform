// 03_DATABASE.md — Auth schema tables: users, devices, sessions, password_resets.
// node-pg-migrate loads .cjs via require() (no ts-node needed on Node 20).
// Run with `--schema=auth` so DDL lands in the auth schema.
const up = (pgm) => {
  pgm.createTable("users", {
    id: { type: "uuid", primaryKey: true },
    username: { type: "varchar(20)", notNull: true, unique: true },
    email: { type: "varchar(120)", unique: true },
    phone: { type: "varchar(20)", unique: true },
    password_hash: { type: "varchar(255)", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "active" },
    role: { type: "varchar(16)", notNull: true, default: "player" },
    language: { type: "varchar(8)", notNull: true, default: "en" },
    theme: { type: "varchar(16)", notNull: true, default: "dark" },
    avatar_url: { type: "varchar(500)" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("devices", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true, references: "users", onDelete: "CASCADE" },
    device_id: { type: "varchar(128)", notNull: true },
    app_version: { type: "varchar(32)", notNull: true },
    ip_address: { type: "inet" },
    last_seen_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("devices", "device_id");
  pgm.addConstraint("devices", "devices_user_device_uniq", { unique: ["user_id", "device_id"] });

  pgm.createTable("sessions", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true, references: "users", onDelete: "CASCADE" },
    device_id: { type: "uuid", references: "devices", onDelete: "SET NULL" },
    refresh_token_hash: { type: "varchar(64)", notNull: true },
    expires_at: { type: "timestamptz", notNull: true },
    revoked: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("sessions", "user_id");
  pgm.createIndex("sessions", "refresh_token_hash");
  pgm.addConstraint("sessions", "sessions_refresh_hash_uniq", { unique: ["refresh_token_hash"] });

  pgm.createTable("password_resets", {
    id: { type: "uuid", primaryKey: true },
    user_id: { type: "uuid", notNull: true, references: "users", onDelete: "CASCADE" },
    otp_hash: { type: "varchar(64)", notNull: true },
    attempts: { type: "integer", notNull: true, default: 0 },
    expires_at: { type: "timestamptz", notNull: true },
    used: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("password_resets", ["user_id", "used"]);
};

const down = (pgm) => {
  pgm.dropTable("password_resets", { ifExists: true });
  pgm.dropTable("sessions", { ifExists: true });
  pgm.dropTable("devices", { ifExists: true });
  pgm.dropTable("users", { ifExists: true });
};

module.exports = { up, down };