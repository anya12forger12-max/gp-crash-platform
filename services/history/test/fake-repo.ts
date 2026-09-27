import { randomUUID } from "node:crypto";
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
  }): Promise<BetHistoryRow> {
    const row = await this.record({
      betId: randomUUID(),
      userId: input.userId,
      username: input.username ?? null,
      roundId: randomUUID(),
      game: "crash",
      amount: input.amount,
      multiplier: input.multiplier ?? null,
      payout: input.payout,
      status: input.status,
      placedAt: input.placedAt,
      settledAt: input.settledAt,
    });
    return row!;
  }
}
