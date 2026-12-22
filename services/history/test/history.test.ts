import { describe, it, expect, beforeEach } from "vitest";
import { historyEnvSchema, type HistoryEnv } from "../src/env.js";
import { buildHistoryService } from "../src/app.js";
import { FakeHistoryRepository } from "./fake-repo.js";
import {
  isBetStatus,
  maskUsername,
  periodWindow,
  rankWinners,
  summarise,
  toTopWins,
  topWinsWindow,
} from "../src/history.js";

const env: HistoryEnv = historyEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LEADERBOARD_MASK: "true",
});

const today = new Date();
const iso = (d: Date) => d.toISOString();

describe("history rules", () => {
  it("validates the bet status enum", () => {
    expect(isBetStatus("cashed_out")).toBe(true);
    expect(isBetStatus("lost")).toBe(true);
    expect(isBetStatus("cancelled")).toBe(true);
    expect(isBetStatus("pending")).toBe(false);
  });

  it("masks usernames so the leaderboard cannot be scraped for handles", () => {
    expect(maskUsername("alice")).toBe("a***e");
    expect(maskUsername("ab")).toBe("a*");
    // a short name must never be exposed in full
    expect(maskUsername("a")).toBe("*");
    expect(maskUsername("")).toBe("***");
    expect(maskUsername(null)).toBe("***");
  });

  it("computes UTC windows for daily and weekly periods", () => {
    const daily = periodWindow("daily", new Date("2026-03-15T12:34:56Z"));
    // a whole UTC day, INCLUDING the current one, and never an empty range
    expect(daily.from.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(daily.to.toISOString()).toBe("2026-03-16T00:00:00.000Z");
    expect(daily.from.getTime()).toBeLessThan(daily.to.getTime());

    const weekly = periodWindow("weekly", new Date("2026-03-15T12:34:56Z"));
    expect(weekly.from.toISOString()).toBe("2026-03-09T00:00:00.000Z");
    expect(weekly.to.toISOString()).toBe("2026-03-16T00:00:00.000Z");

    // regression: the current instant must fall inside both windows
    const now = new Date();
    for (const p of ["daily", "weekly"] as const) {
      const w = periodWindow(p, now);
      expect(now.getTime()).toBeGreaterThanOrEqual(w.from.getTime());
      expect(now.getTime()).toBeLessThan(w.to.getTime());
    }
  });

  it("computes rolling day/month/year windows for the legacy Top feed", () => {
    const at = new Date("2026-03-15T12:34:56Z");
    const day = topWinsWindow("day", at);
    expect(day.from.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(day.to.toISOString()).toBe("2026-03-16T00:00:00.000Z");

    const month = topWinsWindow("month", at);
    expect(month.from.toISOString()).toBe("2026-02-14T00:00:00.000Z");
    expect(month.to.toISOString()).toBe("2026-03-16T00:00:00.000Z");

    const year = topWinsWindow("year", at);
    expect(year.from.toISOString()).toBe("2025-03-16T00:00:00.000Z");
    expect(year.to.toISOString()).toBe("2026-03-16T00:00:00.000Z");
  });

  it("maps already-ranked top wins to masked public rows without exposing an id", () => {
    const rows = [
      // The SQL applied the LIMIT and the payout/settled/bet tie break already;
      // the formatter must not silently reorder or truncate that result.
      { username: "bob", amount: "10", multiplier: "9.00", payout: "90", settledAt: "2026-03-15T11:00:00.000Z" },
      { username: "alice", amount: "10", multiplier: "2.00", payout: "20", settledAt: "2026-03-15T10:00:00.000Z" },
    ];
    const out = toTopWins(rows, { mask: true });
    expect(out.map((row) => row.win)).toEqual(["90", "20"]);
    expect(out[0]!.username).toBe("b*b");
    expect(JSON.stringify(out)).not.toContain("alice");
  });

  it("ranks by payout, breaking ties deterministically", () => {
    const entries = rankWinners(
      [
        { userId: "u1", username: "alice", totalPayout: "10", bestMultiplier: "2.00" },
        { userId: "u2", username: "bob", totalPayout: "50", bestMultiplier: "3.00" },
        { userId: "u3", username: "carol", totalPayout: "10", bestMultiplier: "9.00" },
        { userId: "u4", username: "dave", totalPayout: "0", bestMultiplier: "0" },
      ],
      { mask: true },
    );
    expect(entries.map((e) => e.userId)).toEqual(["u2", "u3", "u1"]);
    expect(entries[0]!.rank).toBe(1);
    // a zero-payout row never ranks
    expect(entries.find((e) => e.userId === "u4")).toBeUndefined();
    // usernames are masked
    expect(entries[0]!.username).toBe("b*b");
    // re-ranking the same input gives the same order (no flicker between refreshes)
    expect(rankWinners([
      { userId: "u1", username: "alice", totalPayout: "10", bestMultiplier: "2.00" },
      { userId: "u2", username: "bob", totalPayout: "50", bestMultiplier: "3.00" },
      { userId: "u3", username: "carol", totalPayout: "10", bestMultiplier: "9.00" },
    ], { mask: true })).toEqual(entries);
  });

  it("summarises wagered / payout / net as 8dp strings", () => {
    const out = summarise([
      { amount: "10", payout: "0" },
      { amount: "20", payout: "45.5" },
    ]);
    expect(out).toEqual({ totalWagered: "30.00000000", totalPayout: "45.50000000", net: "15.50000000" });
  });
});

describe("history service HTTP", () => {
  let repo: FakeHistoryRepository;
  const user = { "x-user-id": "user-1" };
  const service = { "x-service-token": env.SERVICE_TOKEN };

  beforeEach(() => {
    repo = new FakeHistoryRepository();
  });

  const build = () => buildHistoryService({ env, repo });

  it("returns the caller's bets with a summary", async () => {
    const app = await build();
    await repo.seed({ userId: "user-1", amount: "10", payout: "0", status: "lost" });
    await repo.seed({ userId: "user-1", amount: "20", payout: "45.5", status: "cashed_out", multiplier: "2.28" });
    const res = await app.inject({ method: "GET", url: "/v1/history/bets", headers: user });
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.items).toHaveLength(2);
    expect(body.total).toBe(2);
    expect(body.summary.net).toBe("15.50000000");
    await app.close();
  });

  it("never returns another user's bets", async () => {
    const app = await build();
    const other = await repo.seed({ userId: "someone-else", amount: "10", payout: "0", status: "lost" });
    const res = await app.inject({ method: "GET", url: `/v1/history/bets/${other.betId}`, headers: user });
    // 404 rather than 403: do not confirm the bet exists
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("answers 404 for a malformed bet id instead of a database 500", async () => {
    const app = await build();
    // The path segment used to reach Postgres unvalidated: the uuid column
    // rejected it with 22P02 and the client saw a 500 for a bet that cannot exist.
    const res = await app.inject({ method: "GET", url: "/v1/history/bets/not-a-uuid", headers: user });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
    await app.close();
  });

  it("filters by status and rejects an unknown status", async () => {
    const app = await build();
    await repo.seed({ userId: "user-1", amount: "10", payout: "0", status: "lost" });
    await repo.seed({ userId: "user-1", amount: "10", payout: "20", status: "cashed_out", multiplier: "2.00" });
    const won = await app.inject({ method: "GET", url: "/v1/history/bets?status=cashed_out", headers: user });
    expect(won.json().data.items).toHaveLength(1);
    const bad = await app.inject({ method: "GET", url: "/v1/history/bets?status=nonsense", headers: user });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a from/to it cannot parse, instead of failing inside Postgres", async () => {
    const app = await build();
    for (const query of ["from=not-a-date", "to=not-a-date", "from=2026-01-01&to=%20"]) {
      const res = await app.inject({ method: "GET", url: `/v1/history/bets?${query}`, headers: user });
      expect(res.statusCode, query).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
    // a real timestamp still filters
    const ok = await app.inject({ method: "GET", url: "/v1/history/bets?from=2026-01-01T00:00:00Z", headers: user });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("paginates", async () => {
    const app = await build();
    for (let i = 0; i < 5; i++) await repo.seed({ userId: "user-1", amount: "10", payout: "0", status: "lost" });
    const page = await app.inject({ method: "GET", url: "/v1/history/bets?limit=2&offset=0", headers: user });
    expect(page.json().data.items).toHaveLength(2);
    expect(page.json().data.total).toBe(5);
    await app.close();
  });

  it("builds a masked daily leaderboard from settled wins only", async () => {
    const app = await build();
    const nowIso = iso(today);
    await repo.seed({ userId: "user-1", username: "alice", amount: "10", payout: "0", status: "lost", settledAt: nowIso });
    await repo.seed({ userId: "user-2", username: "winner", amount: "10", payout: "99", status: "cashed_out", multiplier: "9.90", settledAt: nowIso });
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard?period=daily" });
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({ rank: 1, userId: "user-2", totalPayout: "99.00000000" });
    // username is masked in the public response
    expect(body.entries[0].username).toBe("w****r"); // 6 chars -> 4 asterisks
    expect(JSON.stringify(body)).not.toContain("winner");
    await app.close();
  });

  it("serves the legacy Top feed with day/month/year windows and masked names", async () => {
    const app = await build();
    // Seed from the window the service itself reports, so a request near
    // midnight cannot move the rows out from under the fixture.
    const probe = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=day" });
    const window = probe.json().data as { from: string; to: string };
    const start = Date.parse(window.from);
    const inDay = iso(new Date(start + 60_000));
    const daysAgo = (n: number) => iso(new Date(start - n * 24 * 60 * 60 * 1000 + 60_000));

    await repo.seed({ userId: "user-1", username: "alice", amount: "10", payout: "500", status: "cashed_out", multiplier: "50.00", settledAt: daysAgo(100) });
    await repo.seed({ userId: "user-2", username: "bob", amount: "10", payout: "99", status: "cashed_out", multiplier: "9.90", settledAt: inDay });
    await repo.seed({ userId: "user-3", username: "carol", amount: "10", payout: "20", status: "cashed_out", multiplier: "2.00", settledAt: daysAgo(10) });
    await repo.seed({ userId: "user-5", username: "roulette", amount: "10", payout: "1000", status: "cashed_out", multiplier: "100.00", settledAt: inDay, game: "roulette" });
    await repo.seed({ userId: "user-4", username: "dave", amount: "10", payout: "0", status: "lost", settledAt: inDay });

    const day = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=day" });
    expect(day.statusCode).toBe(200);
    expect(day.json().data.period).toBe("day");
    expect(day.json().data.entries).toHaveLength(1);
    expect(day.json().data.entries[0]).toMatchObject({ username: "b*b", win: "99", amount: "10", multiplier: "9.90" });
    expect(JSON.stringify(day.json())).not.toContain("bob");
    // a bigger roulette payout must not displace the Aviator feed
    expect(JSON.stringify(day.json())).not.toContain("1000");

    const month = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=month" });
    expect(month.json().data.entries.map((e: { win: string }) => e.win)).toEqual(["99", "20"]);
    const year = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=year" });
    expect(year.json().data.entries.map((e: { win: string }) => e.win)).toEqual(["500", "99", "20"]);

    const bad = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?period=century" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("rejects a malformed Top wins limit instead of passing it to Postgres", async () => {
    const app = await build();
    for (const query of ["limit=0", "limit=2.5", "limit=101", "limit=abc", "limit="]) {
      const res = await app.inject({ method: "GET", url: `/v1/leaderboard/top-wins?${query}` });
      expect(res.statusCode, query).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
    expect((await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins?limit=2" })).statusCode).toBe(200);
    await app.close();
  });

  it("always masks Top wins names even when another board opted out", async () => {
    const app = await buildHistoryService({ env: { ...env, LEADERBOARD_MASK: false }, repo });
    await repo.seed({ userId: "user-2", username: "bob", amount: "10", payout: "99", status: "cashed_out", multiplier: "9.90", settledAt: iso(today) });
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard/top-wins" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.entries[0].username).toBe("b*b");
    expect(JSON.stringify(res.json())).not.toContain("bob");
    await app.close();
  });

  it("excludes a bet settled before the window from a daily board", async () => {
    const app = await build();
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    await repo.seed({ userId: "user-3", username: "old", amount: "10", payout: "500", status: "cashed_out", multiplier: "50.00", settledAt: iso(yesterday) });
    const res = await app.inject({ method: "GET", url: "/v1/leaderboard?period=daily" });
    expect(res.json().data.entries).toHaveLength(0);
    // ...but it is in the weekly window
    const weekly = await app.inject({ method: "GET", url: "/v1/leaderboard?period=weekly" });
    expect(weekly.json().data.entries).toHaveLength(1);
    await app.close();
  });

  it("401s player routes without a user context", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/v1/history/bets" })).statusCode).toBe(401);
    await app.close();
  });

  it("requires a service token for the internal admin route", async () => {
    const app = await build();
    await repo.seed({ userId: "user-9", amount: "10", payout: "0", status: "lost" });
    expect((await app.inject({ method: "GET", url: "/internal/users/user-9/bets" })).statusCode).toBe(401);
    const res = await app.inject({ method: "GET", url: "/internal/users/user-9/bets", headers: service });
    expect(res.json().data.items).toHaveLength(1);
    await app.close();
  });

  it("ignores a redelivered settlement instead of duplicating the bet", async () => {
    const app = await build();
    const input = {
      betId: "11111111-1111-1111-1111-111111111111",
      userId: "user-1",
      roundId: "22222222-2222-2222-2222-222222222222",
      game: "crash",
      amount: "10",
      payout: "0",
      status: "lost" as const,
    };
    const first = await repo.record(input);
    const second = await repo.record(input);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(repo.bets).toHaveLength(1);
    await app.close();
  });
});
