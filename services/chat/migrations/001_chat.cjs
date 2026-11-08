import { pgm } from "node-pg-migrate";

export default async function (pgm: any) {
  pgm.createTable("chat_rooms", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    name: { type: "varchar(64)", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });

  pgm.createTable("chat_messages", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    room: { type: "varchar(64)", notNull: true },
    user_id: { type: "uuid", notNull: true },
    username: { type: "varchar(32)", notNull: true },
    content: { type: "text", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("chat_messages", ["room"]);
  pgm.createIndex("chat_messages", ["created_at"]);
}
