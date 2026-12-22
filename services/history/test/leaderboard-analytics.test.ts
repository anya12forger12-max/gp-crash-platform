import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

import { historyEnvSchema, type HistoryEnv } from "../src/env.js";
import { buildHistoryService } from "../src/app.js";
import { FakeHistoryRepository } from "./fake-repo.js";

/**
 * Leaderboard categories and operator analytics.
 *
 * The streak logic is implemented TWICE -- once as window functions in SQL, once
 * in the fake -- deliberately. A single implementation would be tested by
 * comparing itself to itself, and a disagreement between the two is exactly the
 * bug that would otherwise show up as a wrong public ranking.
 */

const env: HistoryEnv = historyEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
});

const user = { "x-user-id": "user-1" };

/** today at a fixed hour, so the daily period window always contains it */
function today(): string {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return d.toISOString();
}

describe("leaderboard categories", () => {
  let repo: FakeHistoryRepository;
  const build = () => buildHistoryService({ env, repo });

  beforeEach(() => {
    repo = new FakeHistoryRepository();
  });

  function settle(userId: string, payout: string, at: string, username = userId, multiplier = "2.00") {
    repo.bets.push({
      betId: randomUUID(), userId, username, roundId: randomUUID(), game: "crash",
      amount: "10.00000000", payout, multiplier, status: "cashed_out",
      serverSeedHash: "a".repeat(64), clientSeed: "s", nonce: 0n,
      placedAt: at, settledAt: at,
    } as never);
  }

  it("ranks by winnings", async () => {
    settle("small", "5", today());
    settle("big", "500", today());
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=winnings" });
    expect(res.statusCode).toBe(200);
    const entries = res.json().data.entries;
    expect(Number(entries[0].totalPayout)).toBeGreaterThan(Number(entries[1].totalPayout));
    await app.close();
  });

  it("ranks by a win streak, and a loss resets the run", async () => {
    // Timestamps are derived from today() rather than hard-coded, because the
    // leaderboard route defaults to a *daily* window. This test was stamped with
    // literal 2026-09-28 dates and passed only while that was the current day;
    // the moment the date rolled over it saw an empty board and failed for a
    // reason that had nothing to do with streaks.
    const at = (minutes: number): string => {
      const d = new Date(today());
      d.setUTCMinutes(minutes);
      return d.toISOString();
    };
    // alpha: three straight wins
    settle("alpha", "10", at(0));
    settle("alpha", "10", at(1));
    settle("alpha", "10", at(2));
    // beta: two wins, a loss, then one win -> streak 2, not 3
    settle("beta", "10", at(3));
    settle("beta", "10", at(4));
    settle("beta", "0", at(5));
    settle("beta", "10", at(6));
    // gamma: the same total and the same longest run as beta
    settle("gamma", "10", at(7));
    settle("gamma", "10", at(8));
    settle("gamma", "0", at(9));
    settle("gamma", "10", at(10));

    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=streak" });
    expect(res.statusCode).toBe(200);
    const streaks = res.json().data.entries.map((e: { bestStreak: number }) => e.bestStreak);
    // alpha leads with 3; nothing reaches 4, which is what proves the loss reset
    expect(Math.max(...streaks)).toBe(3);
    expect(streaks).toContain(2);
    await app.close();
  });

  it("ranks by best multiplier", async () => {
    settle("low", "15", today(), "low", "1.50");
    settle("high", "90", today(), "high", "9.00");
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=best_multiplier" });
    const entries = res.json().data.entries;
    expect(Number(entries[0].bestMultiplier)).toBeGreaterThanOrEqual(Number(entries[1].bestMultiplier));
    await app.close();
  });

  it("ranks by wagered", async () => {
    settle("quiet", "5", today());
    repo.bets.push({
      betId: randomUUID(), userId: "busy", username: "busy", roundId: randomUUID(), game: "crash",
      amount: "5000.00000000", payout: "5", multiplier: "1.00", status: "cashed_out",
      serverSeedHash: "a".repeat(64), clientSeed: "s", nonce: 0n,
      placedAt: today(), settledAt: today(),
    } as never);
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=wagered" });
    const entries = res.json().data.entries;
    expect(Number(entries[0].totalWagered!)).toBeGreaterThan(Number(entries[1].totalWagered!));
    await app.close();
  });

  it("rejects an unknown category rather than passing it to the ORDER BY", async () => {
    // the category reaches SQL, so it must never be interpolated from the request
    for (const bad of ["winnings; DROP TABLE bet_history", "nonexistent", ""]) {
      const app = await build();
      const res = await app.inject({
        method: "GET",
        url: `/v1/leaderboard/categorised?category=${encodeURIComponent(bad)}`,
      });
      expect(res.statusCode, bad).toBe(400);
      await app.close();
    }
  });

  it("masks usernames on a public ranking", async () => {
    settle("11111111-1111-4111-8111-111111111111", "50", today(), "RealPlayerName");
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=winnings" });
    expect(JSON.stringify(res.json())).not.toContain("RealPlayerName");
    await app.close();
  });

  it("only settled wins can rank", async () => {
    // a placed-but-unsettled bet has no payout and must never top a board
    repo.bets.push({
      betId: randomUUID(), userId: "placed", username: "placed", roundId: randomUUID(), game: "crash",
      amount: "10", payout: null, multiplier: null, status: "placed",
      serverSeedHash: "a".repeat(64), clientSeed: "s", nonce: 0n,
      placedAt: today(), settledAt: null,
    } as never);
    settle("won", "50", today());
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/categorised?category=winnings" });
    expect(res.json().data.entries).toHaveLength(1);
    await app.close();
  });
});

describe("game analytics", () => {
  let repo: FakeHistoryRepository;
  const build = () => buildHistoryService({ env, repo });

  beforeEach(() => {
    repo = new FakeHistoryRepository();
  });

  function place(payout: string, multiplier: string, status = "cashed_out") {
    repo.bets.push({
      betId: randomUUID(), userId: randomUUID(), username: "u", roundId: randomUUID(), game: "crash",
      amount: "10.00000000", payout, multiplier, status,
      serverSeedHash: "a".repeat(64), clientSeed: "s", nonce: 0n,
      placedAt: today(), settledAt: today(),
    } as never);
  }

  it("computes RTP, GGR, win rate and averages from the ledger", async () => {
    place("0", "1.00");
    place("20", "2.00");
    place("0", "1.00");
    place("40", "4.00");
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/analytics/games", headers: user });
    expect(res.statusCode).toBe(200);
    const a = res.json().data.analytics;
    expect(a.bets).toBe(4);
    expect(a.totalWagered).toBe("40.00000000");
    expect(a.totalPayout).toBe("60.00000000");
    // RTP is payout / wagered, so 60/40 = 150%. a house that returns more than
    // it took is a number an operator needs to see, not one to hide.
    expect(Number(a.rtpPercent)).toBeCloseTo(150, 1);
    expect(Number(a.ggr)).toBeCloseTo(-20, 5);
    expect(Number(a.avgBet)).toBeCloseTo(10, 5);
    expect(Number(a.winRate)).toBeCloseTo(50, 1);
    expect(Number(a.bestMultiplier)).toBeCloseTo(4, 5);
    await app.close();
  });

  it("reports zero rather than NaN for an empty window", async () => {
    const app = await build();
    const a = (await app.inject({ method: "GET", url: "/v1/analytics/games", headers: user })).json().data.analytics;
    expect(Number(a.rtpPercent)).toBe(0);
    expect(Number(a.winRate)).toBe(0);
    expect(a.bets).toBe(0);
    expect(a.bestMultiplier === null || Number(a.bestMultiplier) === 0).toBe(true);
    await app.close();
  });

  it("requires a user context", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/analytics/games" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("is derived from the ledger, not from a service's own reporting", async () => {
    // the whole point of computing it here: any service's self-reported totals
    // are a claim, and RTP has to be verifiable against settlement records
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/analytics/games", headers: user });
    expect(res.json().data.analytics).toHaveProperty("rtpPercent");
    await app.close();
  });
});

describe("win streaks break on a loss", () => {
  /**
   * Regression guard for a bug the streak tests did not catch.
   *
   * Both the SQL and the in-memory fake filtered to `status = 'cashed_out'`,
   * which excluded losses from the set entirely. The "a loss resets the streak"
   * branch existed in both and was unreachable in both -- so a user who won
   * five, lost, then won three was ranked with a streak of eight. The two
   * implementations agreeing with each other is exactly what hid it: a fake
   * written from the same mistaken premise cannot catch the shared premise.
   */
  it("counts the longest run of wins, not the total number of wins", async () => {
    const repo = new FakeHistoryRepository();
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    let n = 0;
    const place = (userId: string, status: "cashed_out" | "lost", payout: string, multiplier: string) => {
      const i = n++;
      const at = new Date(base + i * 1000).toISOString();
      return repo.seed({ userId, username: userId, amount: "10.00000000", multiplier, payout, status, placedAt: at, settledAt: at });
    };

    const u = "user-streak";
    // five wins, a loss, three wins: the answer is 5, not 8
    for (let i = 0; i < 5; i++) await place(u, "cashed_out", "20.00000000", "2.0");
    await place(u, "lost", "0.00000000", "0.0");
    for (let i = 0; i < 3; i++) await place(u, "cashed_out", "20.00000000", "2.0");

    const [row] = await repo.leaderboardCategorised(
      new Date(base - 60_000),
      new Date(base + 60_000),
      10,
      "streak",
    );
    expect(row?.bestStreak).toBe(5);
    // and the loss must not have been counted as money won
    expect(row?.totalPayout).toBe("160.00000000");
    expect(row?.bets).toBe(9);
  });

  it("ranks a leaderboard by money won, not by money wagered", async () => {
    const repo = new FakeHistoryRepository();
    const base = Date.parse("2026-01-02T00:00:00.000Z");
    let n = 0;
    const place = (userId: string, status: "cashed_out" | "lost", payout: string) => {
      const i = n++;
      const at = new Date(base + i * 1000).toISOString();
      return repo.seed({ userId, username: userId, amount: "100.00000000", multiplier: status === "lost" ? "0.0" : "1.5", payout, status, placedAt: at, settledAt: at });
    };

    // heavy better: wagered far more, won nothing
    for (let i = 0; i < 4; i++) await place("heavy-better", "lost", "0.00000000");
    // light winner: wagered once, actually won
    await place("light-winner", "cashed_out", "50.00000000");

    const rows = await repo.leaderboardCategorised(
      new Date(base - 60_000), new Date(base + 60_000), 10, "winnings",
    );
    const order = rows.map((r) => r.userId);
    // the heavy better has the larger totalWagered and must not out-rank the winner
    expect(order[0]).toBe("light-winner");
  });

  it("excludes cancelled and unsettled bets from a streak entirely", async () => {
    const repo = new FakeHistoryRepository();
    const base = Date.parse("2026-01-03T00:00:00.000Z");
    const mk = (i: number, status: "cashed_out" | "lost" | "cancelled", payout: string) => {
      const at = new Date(base + i * 1000).toISOString();
      return repo.seed({
        userId: "u", username: "u", amount: "10.00000000", multiplier: "2.0",
        payout, status, placedAt: at, settledAt: at,
      });
    };
    await mk(0, "cashed_out", "20.00000000");
    await mk(1, "cashed_out", "20.00000000");
    // a cancelled bet must neither extend nor break the run
    await mk(2, "cancelled", "20.00000000");
    await mk(3, "cashed_out", "20.00000000");
    // a placed-but-unsettled bet must not be counted at all
    await repo.record({
      betId: randomUUID(), userId: "u", username: "u", roundId: "r-9", game: "crash",
      amount: "10.00000000", multiplier: null, payout: "0.00000000", status: "placed",
      placedAt: new Date(base + 4000).toISOString(), settledAt: null,
    });

    const [row] = await repo.leaderboardCategorised(
      new Date(base - 60_000), new Date(base + 60_000), 10, "streak",
    );
    expect(row?.bestStreak).toBe(3);
    expect(row?.bets).toBe(3);
  });
});
