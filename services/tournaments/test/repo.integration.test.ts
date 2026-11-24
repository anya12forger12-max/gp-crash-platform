import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { PgTournamentsRepository } from "../src/repo.js";

const connectionString = process.env.DATABASE_URL;

/**
 * The fake repository cannot catch a placeholder mismatch in `recordPlay` or a
 * column-alias mismatch in `standingsFor`. Both bugs silently corrupt standings
 * (or make every settlement fail), so cover the real SQL when a migrated
 * database is available.
 */
describe.skipIf(!connectionString)("tournaments repo (postgres integration)", () => {
  let pool: pg.Pool;
  let repo: PgTournamentsRepository;
  let tournamentId: string;
  let userId: string;

  beforeAll(async () => {
    const searchPath = connectionString!.includes("options=")
      ? ""
      : "?options=-csearch_path%3Dtournaments";
    pool = new pg.Pool({ connectionString: connectionString! + searchPath });
    repo = new PgTournamentsRepository(pool);
    tournamentId = randomUUID();
    userId = randomUUID();
    const code = `IT-${randomUUID()}`;

    await pool.query(
      `INSERT INTO tournaments
         (id, code, name, entry_fee, prize_pool, max_entries, payout_ladder, starts_at, ends_at, status)
       VALUES ($1, $2, $3, 10, 0, 10, '[]', now(), now() + interval '1 day', 'open')`,
      [tournamentId, code, "Integration cup"],
    );
    await pool.query(
      `INSERT INTO tournament_entries (id, tournament_id, user_id, stake)
       VALUES ($1, $2, $3, 10)`,
      [randomUUID(), tournamentId, userId],
    );
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query("DELETE FROM tournament_bet_events WHERE tournament_id = $1", [tournamentId]);
    await pool.query("DELETE FROM tournament_entries WHERE tournament_id = $1", [tournamentId]);
    await pool.query("DELETE FROM tournaments WHERE id = $1", [tournamentId]);
    await pool.end();
  });

  it("records a fresh settlement once and ignores a replayed envelope", async () => {
    const eventId = randomUUID();
    await repo.recordPlay({
      eventId,
      tournamentId,
      userId,
      winnings: "12.50000000",
      bestMultiplier: "2.50",
    });

    let standings = await repo.standingsFor(tournamentId, 10);
    expect(standings).toHaveLength(1);
    expect(standings[0]).toMatchObject({
      userId,
      winnings: "12.50000000",
      bestMultiplier: "2.50",
    });

    await repo.recordPlay({
      eventId,
      tournamentId,
      userId,
      winnings: "99.00000000",
      bestMultiplier: "9.99",
    });

    standings = await repo.standingsFor(tournamentId, 10);
    expect(standings[0]).toMatchObject({
      userId,
      winnings: "12.50000000",
      bestMultiplier: "2.50",
    });
  }, 15000);
});
