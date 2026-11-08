import { pgm } from "node-pg-migrate";

export default async function (pgm: any) {
  pgm.createTable("game_sessions", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    game_type: { type: "varchar(32)", notNull: true },
    status: { type: "varchar(16)", notNull: true, default: "waiting" },
    host_id: { type: "uuid", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
    ended_at: { type: "timestamp with time zone" },
  });

  pgm.createTable("game_players", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    session_id: { type: "uuid", notNull: true, references: "game_sessions(id)", onDelete: "CASCADE" },
    user_id: { type: "uuid", notNull: true },
    joined_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("game_players", ["session_id"]);
  pgm.createIndex("game_players", ["user_id"]);
}
