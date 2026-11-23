exports.up = (pgm) => {
  pgm.createSchema("admin", { ifNotExists: true });

  pgm.createTable(
    { schema: "admin", name: "admins" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      email: { type: "varchar(255)", notNull: true, unique: true },
      password_hash: { type: "varchar(255)", notNull: true },
      role: { type: "varchar(32)", notNull: true, default: "support" },
      totp_secret: { type: "varchar(64)", notNull: false },
      active: { type: "boolean", notNull: true, default: true },
      last_login_at: { type: "timestamptz", notNull: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Back-office operators. role: superadmin | finance | risk | support" },
  );

  pgm.createTable(
    { schema: "admin", name: "risk_flags" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      type: { type: "varchar(32)", notNull: true },
      details: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
      status: { type: "varchar(16)", notNull: true, default: "open" },
      reviewed_by: { type: "uuid", references: { schema: "admin", name: "admins" }, onDelete: "SET NULL", notNull: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Risk flags: multi_account | shared_device | shared_ip | abnormal_win" },
  );
  pgm.createIndex({ schema: "admin", name: "risk_flags" }, ["status", "created_at"]);

  pgm.createTable(
    { schema: "admin", name: "platform_config" },
    {
      key: { type: "varchar(128)", primaryKey: true },
      value: { type: "jsonb", notNull: true },
      updated_by: { type: "uuid", references: { schema: "admin", name: "admins" }, onDelete: "SET NULL", notNull: false },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Platform-wide config (min_bet, max_payout, withdrawal thresholds, …). managed by admin-risk" },
  );

  pgm.createTable(
    { schema: "admin", name: "audit_logs" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      sequence_number: { type: "bigserial", notNull: true, unique: true },
      admin_id: { type: "uuid", references: { schema: "admin", name: "admins" }, onDelete: "CASCADE", notNull: true },
      ip_address: { type: "inet", notNull: true },
      user_agent: { type: "text", notNull: true },
      action: { type: "varchar(100)", notNull: true },
      target_resource: { type: "varchar(50)", notNull: true },
      // Not a uuid: a polymorphic target reference. Some targets are uuid (user,
      // admin, risk flag, withdrawal) but others are not — a config change is
      // identified by its key ("house_edge"), and bundle ids are OTA-assigned.
      // The resource type lives in target_resource, so this holds the id alone.
      target_id: { type: "varchar(128)", notNull: false },
      before_state: { type: "jsonb", notNull: false },
      after_state: { type: "jsonb", notNull: false },
      previous_hash: { type: "varchar(64)", notNull: true },
      current_hash: { type: "varchar(64)", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Immutable, append-only, hash-chained admin audit trail. See 002_audit_append_only.cjs and AuditHashFields in repo.ts for the committed row encoding." },
  );
  pgm.createIndex({ schema: "admin", name: "audit_logs" }, ["created_at"]);
};

exports.down = (pgm) => {
  pgm.dropTable({ schema: "admin", name: "audit_logs" });
  pgm.dropTable({ schema: "admin", name: "platform_config" });
  pgm.dropTable({ schema: "admin", name: "risk_flags" });
  pgm.dropTable({ schema: "admin", name: "admins" });
  pgm.dropSchema("admin", { ifExists: true });
};

exports.shorthands = undefined;