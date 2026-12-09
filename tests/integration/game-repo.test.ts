import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgGameRepository } from "../../services/game/src/repo.js";

/**
 * The game repository's SQL, against a real database.
 *
 * This service holds the bets, so its SQL is the most consequential in the
 * platform after the wallet's, and it has been exercised only through an
 * in-memory fake. That fake has now cost us twice on the other side of the
 * codebase: the history leaderboard returned no streak and then reported the
 * wrong one, and the tournaments repository failed every call with an
 * unreferenced `$3`. Both were invisible until a database ran the query.
 *
 * The centrepiece here is `nextUserSeedNonce`. A nonce that repeats is not a
 * cosmetic bug: the whole fairness claim is that a player's outcome is derived
 * from (server seed, client seed, nonce) and cannot be anticipated. If two
 * concurrent bets are handed the same nonce, a player can bet twice, see both
 * outcomes, and learn the curve for a nonce they will be offered again. The
 * implementation inserts-if-absent and then updates, which is two statements and
 * therefore a race unless the database is made to arbitrate it.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_DB = DATABASE_URL.split("?")[0]!;
const pool = new Pool({ connectionString: `${BASE_DB}?options=-csearch_path%3Dgame`, max: 10 });
const repo = new PgGameRepository(pool);

const PLAYER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";

beforeAll(async () => {
  // the catalogue the repository reads, which migrations seed
  const { rows } = await pool.query<{ id: number; code: string }>(
    "SELECT id, code FROM games WHERE code = $1",
    ["crash"],
  );
  if (!rows[0]) {
    throw new Error("the game catalogue is empty; the migration did not seed a crash game");
  }
});

afterAll(async () => {
  await pool.end().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query(
    "TRUNCATE bets, game_rounds, user_seeds, server_seeds RESTART IDENTITY CASCADE",
  );
});

describe("the game repository, executed by Postgres", () => {
  it("creates and reads back a server seed", async () => {
    const seedValue = "ab".repeat(32);
    const created = await repo.createServerSeed(seedValue);
    expect(created.seed).toBe(seedValue);
    // the hash is what a player is shown; the seed itself must not be
    expect(created.seedHash).toHaveLength(64);
    expect(created.revealed).toBe(false);

    const read = await repo.getServerSeed(created.id);
    expect(read?.seed).toBe(seedValue);

    const active = await repo.getActiveServerSeed();
    expect(active?.id).toBe(created.id);
  });

  it("reveals a seed once, and the revealed flag is what makes it auditable", async () => {
    const seed = await repo.createServerSeed("cd".repeat(32));
    await repo.revealServerSeed(seed.id);
    const after = await repo.getServerSeed(seed.id);
    expect(after?.revealed).toBe(true);
    expect(after?.revealedAt).not.toBeNull();
  });

  it("hands out increasing nonces to the same player", async () => {
    const seed = await repo.createServerSeed("ef".repeat(32));
    const first = await repo.nextUserSeedNonce(PLAYER, seed.id);
    const second = await repo.nextUserSeedNonce(PLAYER, seed.id);
    const third = await repo.nextUserSeedNonce(PLAYER, seed.id);
    expect([first, second, third].map(Number)).toEqual([1, 2, 3]);
  });

  it("keeps separate players' nonces independent", async () => {
    const seed = await repo.createServerSeed("12".repeat(32));
    const other = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";
    expect(Number(await repo.nextUserSeedNonce(PLAYER, seed.id))).toBe(1);
    // a different player on the same server seed starts at 1
    expect(Number(await repo.nextUserSeedNonce(other, seed.id))).toBe(1);
    expect(Number(await repo.nextUserSeedNonce(PLAYER, seed.id))).toBe(2);
  });

  it("never issues the same nonce twice under concurrent bets", async () => {
    /**
     * The fairness property, tested by racing it.
     *
     * A repeated nonce is not a cosmetic defect: the platform's claim is that an
     * outcome is derived from (server seed, client seed, nonce) and cannot be
     * anticipated. If two concurrent bets share a nonce the player can bet twice,
     * see both outcomes, and learn the curve for a nonce they will be offered
     * again. The implementation is an insert-if-absent followed by an update, so
     * this is the test that decides whether the database arbitrates the race.
     */
    const seed = await repo.createServerSeed("34".repeat(32));
    const CONCURRENT = 12;
    const nonces = await Promise.all(
      Array.from({ length: CONCURRENT }, () => repo.nextUserSeedNonce(PLAYER, seed.id)),
    );

    const numbers = nonces.map(Number);
    // every nonce is distinct: a duplicate is the failure this guards
    expect(new Set(numbers).size, `nonces were ${numbers.join(", ")}`).toBe(CONCURRENT);
    // and the run is contiguous, so none was skipped either
    expect([...numbers].sort((a, b) => a - b)).toEqual(
      Array.from({ length: CONCURRENT }, (_, i) => i + 1),
    );
  });

  it("does not leave two active user-seed rows behind for one player", async () => {
    // the insert-if-absent is unguarded unless the table forbids duplicates, and
    // a second active row would make getUserSeed non-deterministic
    const seed = await repo.createServerSeed("56".repeat(32));
    await Promise.all(Array.from({ length: 8 }, () => repo.nextUserSeedNonce(PLAYER, seed.id)));
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM user_seeds WHERE user_id = $1 AND server_seed_id = $2 AND active = true",
      [PLAYER, seed.id],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("get-or-create is stable under concurrency", async () => {
    const seed = await repo.createServerSeed("78".repeat(32));
    const made = await Promise.all(
      Array.from({ length: 6 }, () => repo.getOrCreateUserSeed(PLAYER, seed.id, "player-seed", "0")),
    );
    // every caller gets the same row, or the fairness record has two versions
    expect(new Set(made.map((s) => s.id)).size).toBe(1);
  });

  it("stores a round with its crash point and can read it back", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("9a".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(),
      gameId: game.id,
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "round-seed",
      nonce: "0",
      crashPoint: "2.50000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    // numeric(10,2): the database returns the column's own scale, not the
    // 8dp the money layer uses. Compared numerically so the assertion is about
    // the value rather than about Postgres' scale choice.
    expect(Number(round.crashPoint)).toBe(2.5);

    const read = await repo.getRound(round.id);
    expect(read?.id).toBe(round.id);

    // the round number is allocated per game, so two games can both have round 1
    const latest = await repo.getLatestRoundNumber(game.id);
    expect(latest).toBe(round.roundNumber);
  });

  it("records a bet and finds it by its idempotency key", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("bc".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });

    const betId = randomUUID();
    const bet = await repo.insertBet({
      id: betId, userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "1",
      idempotencyKey: "game-bet-key-0001",
    });
    expect(bet.amount).toBe("10.00000000");

    const byKey = await repo.findBetByIdempotencyKey("game-bet-key-0001", PLAYER);
    expect(byKey?.id).toBe(betId);
  });

  it("persists the panel chosen at placement instead of defaulting it later", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("b1".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });

    // The secondary panel is the one that used to read back as the front panel:
    // insertion ignored it and a placement-time UPDATE was optional.
    const secondary = await repo.insertBetIfWaiting({
      id: randomUUID(), userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "1",
      idempotencyKey: "game-bet-panel-s-0001", panel: "s",
    });
    const front = await repo.insertBetIfWaiting({
      id: randomUUID(), userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "2",
      idempotencyKey: "game-bet-panel-f-0001",
    });
    expect(secondary).not.toBeNull();
    expect(front).not.toBeNull();

    // Both the INSERT ... RETURNING row and a fresh read report the stored
    // selector; an omitted panel keeps the legacy/front default.
    const readBack = await repo.getBet(secondary!.id);
    expect(readBack?.panel).toBe("s");
    expect(secondary!.panel).toBe("s");
    expect(front!.panel).toBe("f");

    const { rows } = await pool.query<{ panel: string }>(
      "SELECT panel FROM bets WHERE id = $1", [secondary!.id],
    );
    expect(rows[0]?.panel).toBe("s");
  });

  it("filters rounds by an inclusive timestamptz range", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("b2".repeat(32));
    const makeRound = async (at: string, status: "crashed" | "settled") => {
      const round = await repo.createRound({
        id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
        clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
        roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
      });
      await pool.query(
        "UPDATE game_rounds SET created_at = $2::timestamptz, status = $3 WHERE id = $1",
        [round.id, at, status],
      );
      return round.id;
    };
    const jan1 = await makeRound("2026-01-01T00:00:00.000Z", "crashed");
    const jan2 = await makeRound("2026-01-02T00:00:00.000Z", "crashed");
    const jan3 = await makeRound("2026-01-03T00:00:00.000Z", "settled");

    const all = await repo.listRoundsCursor(game.id, null, 10);
    expect(all.items.map((round) => round.id)).toEqual([jan3, jan2, jan1]);

    // +05:30 is the previous UTC day at 18:30; Postgres compares instants, so
    // this starts at exactly the second round.
    const offset = await repo.listRoundsCursor(game.id, null, 10, {
      from: "2026-01-02T05:30:00+05:30",
      to: "2026-01-02T23:59:59.999Z",
    });
    expect(offset.items.map((round) => round.id)).toEqual([jan2]);

    // Both ends are inclusive, not half-open.
    const exact = await repo.listRoundsCursor(game.id, null, 10, {
      from: "2026-01-02T00:00:00.000Z",
      to: "2026-01-02T00:00:00.000Z",
    });
    expect(exact.items.map((round) => round.id)).toEqual([jan2]);

    // A cursor still applies within the range, so a filtered page cannot repeat
    // or skip rows at equal timestamps.
    const firstPage = await repo.listRoundsCursor(game.id, null, 1);
    expect(firstPage.items.map((round) => round.id)).toEqual([jan3]);
    const secondPage = await repo.listRoundsCursor(game.id, firstPage.nextCursor, 1);
    expect(secondPage.items.map((round) => round.id)).toEqual([jan2]);
    const rangedPage = await repo.listRoundsCursor(game.id, firstPage.nextCursor, 10, {
      from: "2026-01-02T00:00:00.000Z",
    });
    expect(rangedPage.items.map((round) => round.id)).toEqual([jan2]);
  });

  it("refuses a second bet with the same idempotency key rather than paying twice", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("de".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    const input = {
      userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "1",
      idempotencyKey: "game-bet-key-dup",
    };
    await repo.insertBet({ id: randomUUID(), ...input });
    // the unique index on idempotency_key is the boundary, so a duplicate is an
    // error rather than a silently second row
    await expect(repo.insertBet({ id: randomUUID(), ...input })).rejects.toThrow();
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM bets WHERE idempotency_key = $1", [input.idempotencyKey],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("settles a bet to won, lost and cancelled, and the state is durable", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("f0".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const [i, id] of ids.entries()) {
      await repo.insertBet({
        id, userId: PLAYER, roundId: round.id, gameId: game.id, amount: "10.00000000",
        autoCashout: null, clientSeed: "c", nonce: String(i + 1),
        idempotencyKey: `settle-key-000${i + 1}`,
      });
    }
    await repo.setBetCashout(ids[0]!, "2.00000000", "20.00000000");
    await repo.setBetLost(ids[1]!);
    await repo.setBetCancelled(ids[2]!);

    const [won, lost, cancelled] = await Promise.all(ids.map((id) => repo.getBet(id)));
    expect(won?.status).toBe("cashed_out");
    expect(won?.payout).toBe("20.00000000");
    expect(lost?.status).toBe("lost");
    expect(lost?.payout).toBe("0.00000000");
    expect(cancelled?.status).toBe("cancelled");
    // settled_at is what distinguishes a settled bet from a placed one
    expect(won?.settledAt).not.toBeNull();
  });

  it("leaves a placed bet unsettled until it is settled", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("11".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    const id = randomUUID();
    await repo.insertBet({
      id, userId: PLAYER, roundId: round.id, gameId: game.id, amount: "10.00000000",
      autoCashout: null, clientSeed: "c", nonce: "1", idempotencyKey: "placed-key-0001",
    });
    const bet = await repo.getBet(id);
    expect(bet?.status).toBe("placed");
    expect(bet?.settledAt).toBeNull();
  });

  it("refuses to delete a round that still has bets", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("22".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    await repo.insertBet({
      id: randomUUID(), userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "1",
      idempotencyKey: "cascade-key-0001",
    });
    // The foreign key has no ON DELETE CASCADE, and that is the safer default:
    // a round with real bets cannot be quietly removed, so there is no way to
    // delete the record of a round players are relying on. Refusing loudly is
    // the behaviour; a cascade would be the risk.
    await expect(pool.query("DELETE FROM game_rounds WHERE id = $1", [round.id]))
      .rejects.toThrow(/foreign key/i);
    const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM bets");
    expect(rows[0]?.n).toBe(1);
  });

  it("deletes a round's bets first, then the round, so cleanup is still possible", async () => {
    const game = (await pool.query<{ id: number }>("SELECT id FROM games WHERE code = $1", ["crash"])).rows[0]!;
    const seed = await repo.createServerSeed("33".repeat(32));
    const round = await repo.createRound({
      id: randomUUID(), gameId: game.id, serverSeedId: seed.id, seedHash: seed.seedHash,
      clientSeed: "s", nonce: "0", crashPoint: "2.00000000",
      roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    });
    await repo.insertBet({
      id: randomUUID(), userId: PLAYER, roundId: round.id, gameId: game.id,
      amount: "10.00000000", autoCashout: null, clientSeed: "c", nonce: "1",
      idempotencyKey: "cleanup-key-0001",
    });
    // the deliberate order, which is the only order the schema permits
    await pool.query("DELETE FROM bets WHERE round_id = $1", [round.id]);
    await pool.query("DELETE FROM game_rounds WHERE id = $1", [round.id]);
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM game_rounds WHERE id = $1", [round.id],
    );
    expect(rows[0]?.n).toBe(0);
  });
});
