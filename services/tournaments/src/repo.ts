import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import type { Standing, Tournament, TournamentStatus } from "./mechanics.js";

/**
 * Persistence for tournaments.
 *
 * The interesting constraint is the one that spans two tables: taking an entry
 * has to move the player's money, grow the prize pool and consume a slot, and it
 * must do all three or none. Doing it as a read-then-write would let two
 * concurrent entrants both see the last free slot, or let a player be charged a
 * fee for an entry that was never recorded. So `createEntry` runs in one
 * transaction with the row lock held, and the slot check happens inside it.
 */

export interface TournamentRow extends Tournament {
  payoutLadder: string[];
}

export interface EntryRow {
  id: string;
  tournamentId: string;
  userId: string;
  stake: string;
  winnings: string;
  bestMultiplier: string;
  createdAt: string;
}

export interface TournamentsRepository {
  listTournaments(filter: { status?: TournamentStatus; limit: number }): Promise<TournamentRow[]>;
  findByCode(code: string): Promise<TournamentRow | null>;
  findById(id: string): Promise<TournamentRow | null>;
  createTournament(input: Omit<Tournament, "id" | "prizePool" | "createdAt"> & { prizePool?: string }): Promise<TournamentRow>;

  /**
   * Atomically take a slot and grow the pool.
   *
   * Returns "full" when the tournament is at capacity, so the caller can refuse
   * the entry before any money is taken. The caller debits the fee only after
   * this succeeds, and refunds on a subsequent failure.
   */
  tryReserveEntry(tournamentId: string, userId: string, stake: string): Promise<
    { ok: true; entryId: string; entries: number } | { ok: false; reason: string }
  >;

  /**
   * Undo a reservation whose fee was never taken. The wallet client cannot know
   * whether a failed debit committed, so a failed entry must release the seat and
   * the pool rather than compensate with a fresh credit that mints money.
   */
  releaseEntry(tournamentId: string, entryId: string): Promise<boolean>;

  /**
   * Fold a settled bet into an entry. `eventId` is the durable bus envelope id;
   * when provided, the claim and the standings update commit together so an
   * at-least-once redelivery cannot add the same winnings twice.
   */
  recordPlay(input: {
    tournamentId: string;
    userId: string;
    winnings: string;
    bestMultiplier: string;
    eventId?: string;
  }): Promise<void>;

  /** Resolve the tournament an entered player is currently playing. */
  activeTournamentForUser(userId: string): Promise<string | null>;

  standingsFor(tournamentId: string, limit: number): Promise<Array<Omit<Standing, "rank">>>;
  markSettled(tournamentId: string): Promise<boolean>;
  isSettled(tournamentId: string): Promise<boolean>;
}

interface TRow {
  id: string;
  code: string;
  name: string;
  entry_fee: string;
  prize_pool: string;
  max_entries: number;
  payout_ladder: string[];
  starts_at: Date;
  ends_at: Date;
  status: TournamentStatus;
  created_at: Date;
}

function toTournament(r: TRow): TournamentRow {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    entryFee: r.entry_fee,
    prizePool: r.prize_pool,
    maxEntries: r.max_entries,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    status: r.status,
    payoutLadder: Array.isArray(r.payout_ladder) ? r.payout_ladder : [],
    createdAt: r.created_at.toISOString(),
  };
}

const COLS = `id, code, name, entry_fee::text, prize_pool::text, max_entries,
       payout_ladder, starts_at, ends_at, status, created_at`;

export class PgTournamentsRepository implements TournamentsRepository {
  constructor(private readonly pool: Pool) {}

  async listTournaments(filter: { status?: TournamentStatus; limit: number }): Promise<TournamentRow[]> {
    const params: unknown[] = [];
    let where = "";
    if (filter.status) {
      params.push(filter.status);
      where = `WHERE status = $${params.length}`;
    }
    params.push(filter.limit);
    const res = await this.pool.query<TRow>(
      `SELECT ${COLS} FROM tournaments ${where} ORDER BY starts_at DESC, created_at DESC LIMIT $${params.length}`,
      params,
    );
    return res.rows.map(toTournament);
  }

  async findByCode(code: string): Promise<TournamentRow | null> {
    const res = await this.pool.query<TRow>(`SELECT ${COLS} FROM tournaments WHERE code = $1`, [code]);
    return res.rows[0] ? toTournament(res.rows[0]) : null;
  }

  async findById(id: string): Promise<TournamentRow | null> {
    const res = await this.pool.query<TRow>(`SELECT ${COLS} FROM tournaments WHERE id = $1`, [id]);
    return res.rows[0] ? toTournament(res.rows[0]) : null;
  }

  async createTournament(
    input: Omit<Tournament, "id" | "prizePool" | "createdAt"> & { prizePool?: string },
  ): Promise<TournamentRow> {
    const res = await this.pool.query<TRow>(
      `INSERT INTO tournaments
         (code, name, entry_fee, prize_pool, max_entries, payout_ladder, starts_at, ends_at, status)
       VALUES ($1, $2, $3::numeric, COALESCE($4::numeric, 0), $5, $6::jsonb, $7, $8, $9)
       RETURNING ${COLS}`,
      [
        input.code,
        input.name,
        input.entryFee,
        input.prizePool ?? "0",
        input.maxEntries,
        JSON.stringify(input.payoutLadder),
        input.startsAt,
        input.endsAt,
        input.status,
      ],
    );
    return toTournament(res.rows[0]!);
  }

  /**
   * Reserve an entry under a row lock.
   *
   * FOR UPDATE serialises concurrent entrants on the same tournament, so the
   * capacity check and the pool increment see each other. Without it two players
   * could both be admitted past the last slot, and the prize pool would be
   * credited a fee for an entry that does not exist.
   */
  async tryReserveEntry(
    tournamentId: string,
    userId: string,
    stake: string,
  ): Promise<{ ok: true; entryId: string; entries: number } | { ok: false; reason: string }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query<{ status: TournamentStatus; max_entries: number }>(
        `SELECT status, max_entries FROM tournaments WHERE id = $1 FOR UPDATE`,
        [tournamentId],
      );
      const t = lock.rows[0];
      if (!t) {
        await client.query("ROLLBACK");
        return { ok: false, reason: "tournament not found" };
      }
      if (t.status !== "open") {
        await client.query("ROLLBACK");
        return { ok: false, reason: `tournament is ${t.status}` };
      }

      const count = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM tournament_entries WHERE tournament_id = $1`,
        [tournamentId],
      );
      const entries = count.rows[0]?.n ?? 0;
      if (entries >= t.max_entries) {
        await client.query("ROLLBACK");
        return { ok: false, reason: "tournament is full" };
      }

      const existing = await client.query(
        `SELECT 1 FROM tournament_entries WHERE tournament_id = $1 AND user_id = $2`,
        [tournamentId, userId],
      );
      if (existing.rowCount !== 0) {
        await client.query("ROLLBACK");
        return { ok: false, reason: "already entered" };
      }

      const id = randomUUID();
      await client.query(
        `INSERT INTO tournament_entries (id, tournament_id, user_id, stake) VALUES ($1, $2, $3, $4::numeric)`,
        [id, tournamentId, userId, stake],
      );
      // the fee is added to the pool only once the entry exists
      await client.query(
        `UPDATE tournaments SET prize_pool = prize_pool + $2::numeric WHERE id = $1`,
        [tournamentId, stake],
      );
      await client.query("COMMIT");
      return { ok: true, entryId: id, entries: entries + 1 };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async releaseEntry(tournamentId: string, entryId: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const removed = await client.query<{ stake: string }>(
        `DELETE FROM tournament_entries
          WHERE id = $1 AND tournament_id = $2 AND winnings = 0 AND paid_out = false
          RETURNING stake::text AS stake`,
        [entryId, tournamentId],
      );
      const row = removed.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `UPDATE tournaments SET prize_pool = prize_pool - $2::numeric WHERE id = $1`,
        [tournamentId, row.stake],
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Fold a settled bet into an entry.
   *
   * GREATEST rather than addition for the best multiplier so a replayed event
   * cannot invent a record; winnings accumulate because they genuinely can,
   * which is why an envelope id must be claimed in the SAME transaction. Doing
   * it in a separate query would either lose the effect on a crash between the
   * two, or allow a concurrent replay to pass the claim check before the first
   * caller commits.
   */
  async recordPlay(input: {
    tournamentId: string;
    userId: string;
    winnings: string;
    bestMultiplier: string;
    eventId?: string;
  }): Promise<void> {
    // The parameter array is [1, 2, 4, 5] because the placeholders are, and a
    // positional gap is the whole problem: the stray `null` this used to pass as
    // $3 was never referenced by the SQL, so Postgres could not infer a type for
    // it and every call failed with "could not determine data type of parameter
    // $3". A fake repository never notices, because it is not Postgres.
    const update = `UPDATE tournament_entries
          SET winnings = winnings + $3::numeric,
              best_multiplier = GREATEST(best_multiplier, $4::numeric)
        WHERE tournament_id = $1 AND user_id = $2`;
    const params = [input.tournamentId, input.userId, input.winnings, input.bestMultiplier];

    if (!input.eventId) {
      await this.pool.query(update, params);
      return;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const claim = await client.query(
        `INSERT INTO processed_bet_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING`,
        [input.eventId],
      );
      // Zero rows means another delivery already claimed the effect. Returning
      // normally lets the bus ACK this duplicate instead of retrying forever.
      if (claim.rowCount === 0) {
        await client.query("ROLLBACK");
        return;
      }
      await client.query(update, params);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async activeTournamentForUser(userId: string): Promise<string | null> {
    // Game events have no tournament id: the game service does not know which
    // tournament a stake belongs to. The entry row does, so resolve the live
    // tournament from the player's entry instead of dropping the settlement
    // (or paying prizes from arbitrary standings with zero play).
    const res = await this.pool.query<{ id: string }>(
      `SELECT t.id
         FROM tournament_entries e
         JOIN tournaments t ON t.id = e.tournament_id
        WHERE e.user_id = $1
          AND t.status IN ('open', 'running')
          AND now() BETWEEN t.starts_at AND t.ends_at
        ORDER BY t.starts_at DESC
        LIMIT 1`,
      [userId],
    );
    return res.rows[0]?.id ?? null;
  }

  async standingsFor(tournamentId: string, limit: number): Promise<Array<Omit<Standing, "rank">>> {
    // ordered here as well as in the ranking function: the tie-break must be
    // stable across pages, and a bare "top N" without a deterministic order
    // would let a player's rank change between calls
    const res = await this.pool.query<{
      user_id: string;
      username: string | null;
      winnings: string;
      best_multiplier: string;
    }>(
      // tournament_entries carries no username: the entries table stores the
      // stake and winnings, and a display name is resolved by the client from
      // the user service rather than denormalised into a financial table that
      // would then need migrating every time a name changes
      `SELECT e.user_id, NULL::text AS username,
              sum(e.winnings)::text AS winnings,
              max(e.best_multiplier)::text AS "bestMultiplier"
         FROM tournament_entries e
        WHERE e.tournament_id = $1
        GROUP BY e.user_id
        ORDER BY sum(e.winnings) DESC, max(e.best_multiplier) DESC, e.user_id ASC
        LIMIT $2`,
      [tournamentId, limit],
    );
    return res.rows.map((r) => ({
      userId: r.user_id,
      username: r.username,
      winnings: r.winnings,
      bestMultiplier: r.best_multiplier,
    }));
  }

  /**
   * Move a finished tournament to settled, once.
   *
   * The status guard is the settlement idempotency: a second caller, or a retry
   * after a partial failure, updates zero rows and can tell it lost the race.
   */
  async markSettled(tournamentId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE tournaments SET status = 'settled', settled_at = now()
        WHERE id = $1 AND status <> 'settled'`,
      [tournamentId],
    );
    return res.rowCount === 1;
  }

  async isSettled(tournamentId: string): Promise<boolean> {
    const res = await this.pool.query<{ status: TournamentStatus }>(
      `SELECT status FROM tournaments WHERE id = $1`,
      [tournamentId],
    );
    return res.rows[0]?.status === "settled";
  }
}
