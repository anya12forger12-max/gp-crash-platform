import { pgm } from "node-pg-migrate";

export default async function (pgm: any) {
  pgm.createTable("leaderboard_entries", {
    id: { type: "uuid", notNull: true, primaryKey: true, default: pgm.func("gen_random_uuid()") },
    user_id: { type: "uuid", notNull: true },
    username: { type: "varchar(32)", notNull: true },
    game_type: { type: "varchar(32)", notNull: true },
    score: { type: "integer", notNull: true },
    created_at: { type: "timestamp with time zone", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("leaderboard_entries", ["game_type", "score"]);
  pgm.createIndex("leaderboard_entries", ["user_id"]);
}
