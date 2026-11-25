import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

import { PgHistoryRepository } from "../../services/history/src/repo.js";
import { historyEnvSchema, type HistoryEnv } from "../../services/history/src/env.js";
import { buildHistoryService } from "../../services/history/src/app.js";
import { LEADERBOARD_CATEGORIES, TOP_WINS_GAME } from "../../services/history/src/repo.js";

/**
 * The history service's SQL, against a real database.
 *
 * The leaderboard is the most intricate query in the platform: a categorised
 * ORDER BY, a three-stage CTE, an aggregate with a FILTER clause, a window
 * function over a running total to group streak runs, and a row_number inside a
 * CASE. It has been tested exclusively against an in-memory fake.
 *
 * That fake is the reason this file exists, and the reason to distrust the
 * arrangement in general. I wrote the streak query *and* its fake, made the same
 * mistaken assumption in both -- that filtering to `cashed_out` excluded losses
 * from the set -- and because the two agreed, neither could catch the other. An
 * in-memory double is a statement of what you believe the code should do; it is
 * not evidence that the code does it, and for anything a database evaluates, the
 * only witness is the database.
 *
 * So: the real repository, the real queries, real Postgres. A syntax error or a
 * precedence surprise in any of that is caught here and nowhere else.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_DB = DATABASE_URL.split("?")[0]!;
const pools: Record<string, Pool> = {};
const poolFor = (schema: string): Pool => {
  pools[schema] ??= new Pool({
    connectionString: `${BASE_DB}?options=-csearch_path%3D${schema}`,
    max: 4,
  });
  return pools[schema]!;
};

let repo: PgHistoryRepository;
let app: Awaited<ReturnType<typeof buildHistoryService>>;
const env: HistoryEnv = historyEnvSchema.parse({
  NODE_ENV: "test",
  PORT: "3005",
  DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dhistory`,
  REDIS_URL,
  SERVICE_TOKEN: "integration-service-token-0123456789",
  LOG_LEVEL: "silent",
});

const ALPHA = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const BETA = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";
const GAMMA = "cccccccc-3333-4333-8333-cccccccc3333";

const from = new Date("2026-01-01T00:00:00.000Z");
const to = new Date("2027-01-01T00:00:00.000Z");

let seq = 0;
const ids = { bet: [] as string[], round: [] as string[] };
async function place(
  userId: string,
  status: "cashed_out" | "lost" | "cancelled" | "placed",
  payout: string,
  at: string,
  multiplier: string,
  game = TOP_WINS_GAME,
): Promise<void> {
  seq += 1;
  await repo.record({
    // bet_id and round_id are uuid columns; a readable id like "bet-1" is not a
    // legal value and the database, quite rightly, refuses it
    betId: ids.bet[seq] ?? (ids.bet[seq] = randomUUID()),
    userId,
    username: userId.slice(0, 4),
    roundId: ids.round[seq] ?? (ids.round[seq] = randomUUID()),
    game,
    amount: "10.00000000",
    multiplier: multiplier === "0" ? null : multiplier,
    payout,
    status,
    placedAt: at,
    settledAt: status === "placed" ? null : at,
  });
}

const minute = (n: number): string => new Date(from.getTime() + n * 60_000).toISOString();

beforeAll(async () => {
  repo = new PgHistoryRepository(poolFor("history"));
  app = await buildHistoryService({ env, repo, redis: undefined as never });
}, 60_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  for (const p of Object.values(pools)) await p.end().catch(() => undefined);
});

beforeEach(async () => {
  seq = 0;
  await poolFor("history").query("TRUNCATE bet_history RESTART IDENTITY CASCADE");
});

describe("the categorised leaderboard, executed by Postgres", () => {
  it("every category runs: the ORDER BY is built from aggregate expressions", () => {
    // The categorised query interpolates an ORDER BY built from aggregates, and
    // two of them carry a FILTER clause. A cast on a filtered aggregate is a
    // precedence question no amount of reading settles, so every category is
    // executed rather than the one that happens to look riskiest.
    expect(LEADERBOARD_CATEGORIES.length).toBe(4);
  });

  it("runs each category without a SQL error", async () => {
    await place(ALPHA, "cashed_out", "50.00000000", minute(1), "5.0");
    await place(BETA, "lost", "0.00000000", minute(2), "0");

    for (const category of LEADERBOARD_CATEGORIES) {
      const rows = await repo.leaderboardCategorised(from, to, 10, category);
      expect(Array.isArray(rows), `${category} did not return an array`).toBe(true);
    }
  });

  it("counts the longest run of wins, and a loss ends the run", async () => {
    // five wins, a loss, three wins. The answer is 5. The pre-ledger version of
    // this filtered to cashed_out, which removed the loss from the set and made
    // its own "a loss resets the streak" branch unreachable, so it reported 8.
    for (let i = 0; i < 5; i++) await place(ALPHA, "cashed_out", "20.00000000", minute(i + 1), "2.0");
    await place(ALPHA, "lost", "0.00000000", minute(6), "0");
    for (let i = 0; i < 3; i++) await place(ALPHA, "cashed_out", "20.00000000", minute(7 + i), "2.0");

    const [row] = await repo.leaderboardCategorised(from, to, 10, "streak");
    expect(row?.bestStreak).toBe(5);
    // the loss is counted as a bet and a wager, but never as money won
    expect(row?.bets).toBe(9);
    expect(row?.totalPayout).toBe("160.00000000");
  });

  it("ranks a heavy better below an actual winner, by money won", async () => {
    // GAMMA wagers far more and wins nothing. If winnings ranked by total staked
    // -- or if the FILTER did not apply -- GAMMA would come top.
    for (let i = 0; i < 4; i++) await place(GAMMA, "lost", "0.00000000", minute(i + 1), "0");
    await place(ALPHA, "cashed_out", "50.00000000", minute(9), "5.0");

    const rows = await repo.leaderboardCategorised(from, to, 10, "winnings");
    expect(rows[0]?.userId).toBe(ALPHA);
    // and the same ordering must hold when the category is best_multiplier
    const byMultiplier = await repo.leaderboardCategorised(from, to, 10, "best_multiplier");
    expect(byMultiplier[0]?.userId).toBe(ALPHA);
  });

  it("counts wagers for a player who only ever lost", async () => {
    await place(GAMMA, "lost", "0.00000000", minute(1), "0");
    await place(GAMMA, "lost", "0.00000000", minute(2), "0");
    const rows = await repo.leaderboardCategorised(from, to, 10, "wagered");
    const row = rows.find((r) => r.userId === GAMMA);
    expect(row?.totalWagered).toBe("20.00000000");
    expect(Number(row?.totalPayout)).toBe(0);
  });

  it("excludes cancelled and unsettled bets from a streak", async () => {
    await place(ALPHA, "cashed_out", "20.00000000", minute(1), "2.0");
    await place(ALPHA, "cashed_out", "20.00000000", minute(2), "2.0");
    // a cancelled bet must neither extend the run nor break it
    await place(ALPHA, "cancelled", "20.00000000", minute(3), "2.0");
    await place(ALPHA, "cashed_out", "20.00000000", minute(4), "2.0");
    await place(ALPHA, "placed", "0.00000000", minute(5), "0");

    const [row] = await repo.leaderboardCategorised(from, to, 10, "streak");
    expect(row?.bestStreak).toBe(3);
    expect(row?.bets).toBe(3);
  });

  it("returns no rows rather than a bad one for an empty window", async () => {
    const rows = await repo.leaderboardCategorised(from, to, 10, "winnings");
    expect(rows).toEqual([]);
  });

  it("computes game analytics from the same rows the board is built from", async () => {
    await place(ALPHA, "cashed_out", "50.00000000", minute(1), "5.0");
    await place(ALPHA, "lost", "0.00000000", minute(2), "0");
    await place(ALPHA, "cashed_out", "30.00000000", minute(3), "3.0");

    const a = await repo.gameAnalytics(from, to);
    // 3 bets placed, 2 settled as wins, average payout across the winners only
    expect(Number(a.bets)).toBe(3);
    expect(Number(a.settled)).toBe(2);
    expect(Number(a.avgPayout)).toBe(40);
    // 80 paid back on 30 staked
    expect(Number(a.rtpPercent)).toBeCloseTo((80 / 30) * 100, 4);
    // and a loss contributes to volume without contributing to winnings
    expect(Number(a.totalWagered)).toBe(30);
    expect(Number(a.totalPayout)).toBe(80);
  });

  it("serves the streak over HTTP, so the alias survives the whole route", async () => {
    // The route's window is today, so the fixtures have to be today: the repo
    // tests above use a fixed 2026 window, which the HTTP layer never sees.
    const now = Date.now();
    const today = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();
    await place(ALPHA, "cashed_out", "50.00000000", today(-2), "5.0");
    await place(ALPHA, "lost", "0.00000000", today(-1), "0");
    await place(ALPHA, "cashed_out", "30.00000000", today(0), "3.0");

    const res = await app.inject({
      method: "GET",
      url: "/v1/leaderboard/categorised?category=streak",
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    const entries = res.json().data.entries as Array<{ bestStreak?: number }>;
    expect(entries.length).toBe(1);
    // the field the whole streak feature exists to publish. It was silently
    // absent before: the SQL alias was snake_case while the declared type was
    // camelCase, and maskOrdered drops a field it cannot find.
    expect(entries[0]?.bestStreak).toBe(1);
  });

  it("refuses a category outside the closed set instead of interpolating it", async () => {
    // The ORDER BY is built from a map, never from the request, so an unknown
    // category must be a 400 and not a SQL fragment.
    const res = await app.inject({
      method: "GET",
      url: "/v1/leaderboard/categorised?category=winnings;DROP%20TABLE%20bet_history",
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(res.statusCode).toBe(400);
    // and the table is still there
    const { rows } = await poolFor("history").query("SELECT count(*)::int AS n FROM bet_history");
    expect(rows[0]?.n).toBe(0);
  });

  it("rejects a replay of the same bet rather than double counting it", async () => {
    await place(ALPHA, "cashed_out", "50.00000000", minute(1), "5.0");
    // the same bet id again, as a redelivered event would be
    await repo.record({
      betId: ids.bet[1]!,
      userId: ALPHA,
      username: "aaaa",
      roundId: ids.round[1]!,
      game: "crash",
      amount: "10.00000000",
      multiplier: "5.0",
      payout: "50.00000000",
      status: "cashed_out",
      placedAt: minute(1),
      settledAt: minute(1),
    });
    const { rows } = await poolFor("history").query("SELECT count(*)::int AS n FROM bet_history");
    expect(rows[0]?.n).toBe(1);
  });

  it("lets two players bet on the same round, which rounds being shared implies", async () => {
    await place(ALPHA, "cashed_out", "50.00000000", minute(1), "5.0");
    await repo.record({
      betId: randomUUID(),
      userId: BETA,
      username: "bbbb",
      // the same round, a different bet: rounds are shared, bets are not
      roundId: ids.round[1]!,
      game: "crash",
      amount: "10.00000000",
      multiplier: "5.0",
      payout: "50.00000000",
      status: "cashed_out",
      placedAt: minute(1),
      settledAt: minute(1),
    });
    const { rows } = await poolFor("history").query("SELECT count(*)::int AS n FROM bet_history");
    expect(rows[0]?.n).toBe(2);
  });
});

describe("top wins, executed by Postgres", () => {
  it("filters by game and half-open window, keeps ms precision and breaks ties by bet id", async () => {
    const winFrom = new Date("2026-06-01T00:00:00.000Z");
    const winTo = new Date("2026-06-02T00:00:00.000Z");
    const inside = "2026-06-01T00:00:00.123Z";
    // Fixed ids make the SQL's bet_id DESC tie break observable in the feed.
    ids.bet[1] = "00000000-0000-4000-8000-000000000001";
    ids.bet[2] = "00000000-0000-4000-8000-000000000002";
    await place(ALPHA, "cashed_out", "100.00000000", inside, "10.0");
    await place(BETA, "cashed_out", "100.00000000", inside, "10.0");
    await place(GAMMA, "cashed_out", "1000.00000000", inside, "100.0", "roulette");
    await place(GAMMA, "cashed_out", "500.00000000", "2026-05-31T23:59:59.999Z", "50.0");
    await place(GAMMA, "cashed_out", "500.00000000", "2026-06-02T00:00:00.000Z", "50.0");
    await place(ALPHA, "lost", "0.00000000", inside, "0");

    const rows = await repo.topWins(winFrom, winTo, 10, TOP_WINS_GAME);
    expect(rows.map((r) => r.payout)).toEqual(["100.00000000", "100.00000000"]);
    // equal payout and timestamp: the higher bet id wins, deterministically
    expect(rows.map((r) => r.username)).toEqual(["bbbb", "aaaa"]);
    expect(rows[0]?.settledAt).toBe("2026-06-01T00:00:00.123Z");
  });

  it("publishes only masked crash wins over HTTP, even with masking disabled", async () => {
    const unmasked = await buildHistoryService({ env: { ...env, LEADERBOARD_MASK: false }, repo });
    const now = new Date().toISOString();
    await place(ALPHA, "cashed_out", "50.00000000", now, "5.0");
    await place(BETA, "cashed_out", "1000.00000000", now, "100.0", "roulette");

    const res = await unmasked.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=day" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.entries).toHaveLength(1);
    expect(body.data.entries[0].username).toBe("a**a");
    expect(JSON.stringify(body)).not.toContain(ALPHA);
    expect(JSON.stringify(body)).not.toContain("1000");
    expect(JSON.stringify(body)).not.toContain("userId");

    const bad = await unmasked.inject({ method: "GET", url: "/v1/leaderboard/top-wins?limit=2.5" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
    await unmasked.close();
  });
});
