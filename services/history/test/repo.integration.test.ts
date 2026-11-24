import { describe, it, expect } from "vitest";
import pg from "pg";
import { PgHistoryRepository, anonymisedUserId } from "../src/repo.js";

// Run with a migrated history schema:
//   DATABASE_URL=postgres://gaming:gaming@localhost:5432/gaming?options=-csearch_path%3Dhistory pnpm test
const DATABASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(DATABASE_URL);

describe.skipIf(!enabled)("history repo (integration)", () => {
  it("anonymises retained rows in both the ledger and the daily rollup", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    const repo = new PgHistoryRepository(pool);
    const userId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    const token = anonymisedUserId(userId);
    const betId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    const roundId = (await pool.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;

    try {
      await pool.query(
        `INSERT INTO bet_history (bet_id, user_id, username, round_id, game, amount, payout, status)
         VALUES ($1, $2, 'RealPlayerName', $3, 'crash', 10, 20, 'cashed_out')`,
        [betId, userId, roundId],
      );
      await pool.query(
        `INSERT INTO leaderboard_daily (day, user_id, username, total_payout, total_wagered, best_multiplier, bets)
         VALUES (CURRENT_DATE, $1, 'RealPlayerName', 20, 10, 2, 1)`,
        [userId],
      );

      expect(await repo.anonymiseUser(userId)).toBe(1);
      expect(await repo.recentForUser(userId, 5)).toEqual([]);

      const bet = await pool.query<{ userId: string; username: string | null }>(
        "SELECT user_id::text AS \"userId\", username FROM bet_history WHERE bet_id = $1",
        [betId],
      );
      expect(bet.rows[0]).toMatchObject({ userId: token, username: null });
      const daily = await pool.query<{ userId: string; username: string | null }>(
        "SELECT user_id::text AS \"userId\", username FROM leaderboard_daily WHERE user_id = $1",
        [token],
      );
      expect(daily.rows).toHaveLength(1);
      expect(daily.rows[0]).toMatchObject({ username: null });
      expect(JSON.stringify([...bet.rows, ...daily.rows])).not.toContain(userId);
      expect(JSON.stringify([...bet.rows, ...daily.rows])).not.toContain("RealPlayerName");
    } finally {
      await pool.query("DELETE FROM leaderboard_daily WHERE user_id IN ($1, $2)", [userId, token]);
      await pool.query("DELETE FROM bet_history WHERE bet_id = $1", [betId]);
      await pool.end();
    }
  });
});
