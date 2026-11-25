import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import type { BetFilter, BetHistoryRow, HistoryRepository, RecordBetInput } from "../src/repo.js";
import type { BetStatus } from "../src/history.js";

/** In-memory HistoryRepository mirroring the SQL constraints. */
export class FakeHistoryRepository implements HistoryRepository {
  bets: BetHistoryRow[] = [];

  async record(input: RecordBetInput): Promise<BetHistoryRow | null> {
    // bet_id is the PK: a redelivered settlement is a no-op
    if (this.bets.some((b) => b.betId === input.betId)) return null;
    const now = new Date().toISOString();
    const row: BetHistoryRow = {
      betId: input.betId,
      userId: input.userId,
      username: input.username ?? null,
      roundId: input.roundId,
      game: input.game,
      amount: input.amount,
      multiplier: input.multiplier ?? null,
      payout: input.payout,
      status: input.status,
      serverSeedHash: input.serverSeedHash ?? null,
      clientSeed: input.clientSeed ?? null,
      nonce: input.nonce ?? null,
      placedAt: input.placedAt ?? now,
      settledAt: input.settledAt ?? now,
    };
    this.bets.push(row);
    return { ...row };
  }

  async findBet(betId: string): Promise<BetHistoryRow | null> {
    const found = this.bets.find((b) => b.betId === betId);
    return found ? { ...found } : null;
  }

  private apply(filter: Omit<BetFilter, "limit" | "offset">): BetHistoryRow[] {
    return this.bets.filter((b) => {
      if (b.userId !== filter.userId) return false;
      if (filter.game && b.game !== filter.game) return false;
      if (filter.status && b.status !== filter.status) return false;
      if (filter.from && b.placedAt < filter.from) return false;
      if (filter.to && b.placedAt >= filter.to) return false;
      return true;
    });
  }

  async listBets(filter: BetFilter): Promise<BetHistoryRow[]> {
    return this.apply(filter)
      .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
      .slice(filter.offset, filter.offset + filter.limit)
      .map((r) => ({ ...r }));
  }

  async countBets(filter: Omit<BetFilter, "limit" | "offset">): Promise<number> {
    return this.apply(filter).length;
  }

  async leaderboard(from: Date, to: Date, limit: number) {
    const inWindow = this.bets.filter(
      (b) => b.status === "cashed_out" && b.settledAt !== null && b.settledAt >= from.toISOString() && b.settledAt < to.toISOString(),
    );
    const byUser = new Map<string, { total: number; best: number; username: string | null }>();
    for (const b of inWindow) {
      const entry = byUser.get(b.userId) ?? { total: 0, best: 0, username: b.username };
      entry.total += Number(b.payout);
      entry.best = Math.max(entry.best, Number(b.multiplier ?? 0));
      byUser.set(b.userId, entry);
    }
    return [...byUser.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, limit)
      .map(([userId, v]) => ({
        userId,
        username: v.username,
        totalPayout: v.total.toFixed(8),
        bestMultiplier: v.best.toFixed(2),
      }));
  }

  async topWins(from: Date, to: Date, limit: number, game: string) {
    return this.bets
      .filter(
        (b) =>
          b.status === "cashed_out" &&
          Number(b.payout) > 0 &&
          b.game === game &&
          b.settledAt !== null &&
          b.settledAt >= from.toISOString() &&
          b.settledAt < to.toISOString(),
      )
      .sort((a, b) =>
        new Decimal(b.payout).comparedTo(new Decimal(a.payout)) ||
        b.settledAt!.localeCompare(a.settledAt!) ||
        b.betId.localeCompare(a.betId),
      )
      .slice(0, limit)
      .map((b) => ({
        username: b.username,
        amount: b.amount,
        multiplier: b.multiplier,
        payout: b.payout,
        settledAt: b.settledAt!,
      }));
  }

  async recentForUser(userId: string, limit: number): Promise<BetHistoryRow[]> {
    return this.bets
      .filter((b) => b.userId === userId)
      .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  /** test helper: insert with an explicit status/settlement time */
  async seed(input: {
    userId: string;
    username?: string;
    amount: string;
    payout: string;
    status: BetStatus;
    multiplier?: string;
    settledAt?: string;
    placedAt?: string;
    game?: string;
  }): Promise<BetHistoryRow> {
    const row = await this.record({
      betId: randomUUID(),
      userId: input.userId,
      username: input.username ?? null,
      roundId: randomUUID(),
      game: input.game ?? "crash",
      amount: input.amount,
      multiplier: input.multiplier ?? null,
      payout: input.payout,
      status: input.status,
      placedAt: input.placedAt,
      settledAt: input.settledAt,
    });
    return row!;
  }

  /**
   * Mirrors the SQL's streak logic in application code: a cashed-out bet with a
   * payout > 0 extends the run, a loss resets it. Implemented independently of
   * the SQL so a disagreement between the two shows up as a failing test rather
   * than as a wrong leaderboard in production.
   *
   * This previously filtered to `cashed_out` only, which made its own reset
   * branch unreachable and agreed with the SQL's identical bug -- the two
   * implementations agreeing is precisely what made it invisible. Losses are
   * now included so a loss can break a run, in both.
   */
  async leaderboardCategorised(from: Date, to: Date, limit: number, category: string) {
    const settled = this.bets
      .filter(
        (b) =>
          (b.status === "cashed_out" || b.status === "lost") &&
          b.settledAt !== null &&
          b.settledAt >= from.toISOString() &&
          b.settledAt < to.toISOString(),
      )
      .sort((a, b) => a.settledAt!.localeCompare(b.settledAt!));

    const byUser = new Map<
      string,
      { total: number; wagered: number; best: number; streak: number; run: number; username: string | null }
    >();
    for (const b of settled) {
      const e = byUser.get(b.userId) ?? { total: 0, wagered: 0, best: 0, streak: 0, run: 0, username: b.username };
      const won = b.status === "cashed_out" && Number(b.payout) > 0;
      // only money actually paid out counts toward winnings and the best hit
      if (b.status === "cashed_out") {
        e.total += Number(b.payout);
        e.best = Math.max(e.best, Number(b.multiplier ?? 0));
      }
      e.wagered += Number(b.amount);
      if (won) {
        e.run += 1;
        e.streak = Math.max(e.streak, e.run);
      } else {
        e.run = 0;
      }
      byUser.set(b.userId, e);
    }

    const rows = [...byUser.entries()].map(([userId, e]) => ({
      userId,
      username: e.username,
      totalPayout: e.total.toFixed(8),
      bestMultiplier: String(e.best),
      totalWagered: e.wagered.toFixed(8),
      bets: settled.filter((b) => b.userId === userId).length,
      bestStreak: e.streak,
    }));

    const order: Record<string, (r: (typeof rows)[number]) => number> = {
      winnings: (r) => -Number(r.totalPayout),
      wagered: (r) => -Number(r.totalWagered),
      best_multiplier: (r) => -Number(r.bestMultiplier),
      streak: (r) => -r.bestStreak,
    };
    rows.sort((a, b) => (order[category] ?? order.winnings!)(a) - (order[category] ?? order.winnings!)(b));
    return rows.slice(0, limit);
  }

  async gameAnalytics(from: Date, to: Date) {
    const placed = this.bets.filter(
      (b) => b.placedAt >= from.toISOString() && b.placedAt < to.toISOString(),
    );
    const settled = placed.filter((b) => b.status === "cashed_out");
    // Money accumulators mirror the real repository: Decimal, never float, so
    // the fake has the same contract it is standing in for (float subtraction
    // of near-equal totals rounds GGR to the wrong 1e-8 digit).
    let wagered = new Decimal(0);
    for (const b of placed) wagered = wagered.plus(b.amount || "0");
    let payout = new Decimal(0);
    for (const b of placed) payout = payout.plus(b.payout || "0");
    const winners = settled.filter((b) => Number(b.payout) > 0).length;
    return {
      bets: placed.length,
      settled: settled.length,
      totalWagered: wagered.toFixed(8),
      totalPayout: payout.toFixed(8),
      ggr: wagered.minus(payout).toFixed(8),
      rtpPercent: wagered.gt(0) ? payout.div(wagered).times(100).toFixed(4) : "0.0000",
      avgBet: placed.length > 0 ? wagered.div(placed.length).toFixed(8) : "0.00000000",
      avgPayout: settled.length > 0 ? payout.div(settled.length).toFixed(8) : "0.00000000",
      winRate: placed.length > 0 ? ((winners / placed.length) * 100).toFixed(4) : "0.0000",
      bestMultiplier: placed.length > 0 ? String(Math.max(...placed.map((b) => Number(b.multiplier ?? 0)))) : "0",
    };
  }
}
