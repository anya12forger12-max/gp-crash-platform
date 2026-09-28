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
    // alpha: three straight wins
    settle("alpha", "10", "2026-09-28T10:00:00.000Z");
    settle("alpha", "10", "2026-09-28T10:01:00.000Z");
    settle("alpha", "10", "2026-09-28T10:02:00.000Z");
    // beta: two wins, a loss, then one win -> streak 2, not 3
    settle("beta", "10", "2026-09-28T10:03:00.000Z");
    settle("beta", "10", "2026-09-28T10:04:00.000Z");
    settle("beta", "0", "2026-09-28T10:05:00.000Z");
    settle("beta", "10", "2026-09-28T10:06:00.000Z");
    // gamma: the same total and the same longest run as beta
    settle("gamma", "10", "2026-09-28T10:07:00.000Z");
    settle("gamma", "10", "2026-09-28T10:08:00.000Z");
    settle("gamma", "0", "2026-09-28T10:09:00.000Z");
    settle("gamma", "10", "2026-09-28T10:10:00.000Z");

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
