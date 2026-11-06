// Support tickets: player tickets, agent messages, and the per-ticket
// record of who viewed or changed what. The hash-chained admin audit
// trail lives in admin-risk; this is the support-side record.
exports.up = (pgm) => {
  pgm.createSchema("support", { ifNotExists: true });

  pgm.createTable(
    { schema: "support", name: "support_tickets" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      user_id: { type: "uuid", notNull: true },
      subject: { type: "varchar(120)", notNull: true },
      category: { type: "varchar(32)", notNull: true },
      priority: { type: "varchar(16)", notNull: true, default: "normal" },
      status: { type: "varchar(16)", notNull: true, default: "open" },
      assigned_admin_id: { type: "uuid", notNull: false },
      resolution_note: { type: "text", notNull: false },
      resolved_at: { type: "timestamptz", notNull: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
      updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Support tickets. No money columns: this service never moves funds." },
  );
  pgm.createIndex({ schema: "support", name: "support_tickets" }, ["user_id", "updated_at"]);
  pgm.createIndex({ schema: "support", name: "support_tickets" }, ["status", "priority", "updated_at"]);

  pgm.createTable(
    { schema: "support", name: "support_messages" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      ticket_id: { type: "uuid", notNull: true, references: { schema: "support", name: "support_tickets" }, onDelete: "CASCADE" },
      author_type: { type: "varchar(16)", notNull: true },
      author_id: { type: "uuid", notNull: true },
      body: { type: "text", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Ticket messages. author_type: player | agent." },
  );
  pgm.createIndex({ schema: "support", name: "support_messages" }, ["ticket_id", "created_at"]);

  pgm.createTable(
    { schema: "support", name: "support_ticket_events" },
    {
      id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
      ticket_id: { type: "uuid", notNull: true, references: { schema: "support", name: "support_tickets" }, onDelete: "CASCADE" },
      admin_id: { type: "uuid", notNull: true },
      action: { type: "varchar(32)", notNull: true },
      note: { type: "text", notNull: false },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { comment: "Who viewed or changed a ticket, when, and (for views) under what justification." },
  );
  pgm.createIndex({ schema: "support", name: "support_ticket_events" }, ["ticket_id", "created_at"]);
};

exports.down = (pgm) => {
  pgm.dropTable({ schema: "support", name: "support_ticket_events" });
  pgm.dropTable({ schema: "support", name: "support_messages" });
  pgm.dropTable({ schema: "support", name: "support_tickets" });
  pgm.dropSchema("support", { ifExists: true });
};

exports.shorthands = undefined;
