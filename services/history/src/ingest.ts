import type { EventEnvelope } from "@gp/event-bus";
import { isBetStatus } from "./history.js";
import type { HistoryRepository } from "./repo.js";

/**
 * Translate one `bet.settled` envelope into a history row.
 *
 * The publication time is the settlement time. Passing it through matters:
 * leaderboards and streak analytics filter on `settled_at`, so a row inserted
 * without it can never qualify for a daily/weekly ranking no matter how many
 * bets are recorded. Keeping the mapping here also makes that contract testable
 * without a live Redis consumer.
 */
export async function recordSettlement(
  repo: HistoryRepository,
  envelope: EventEnvelope,
): Promise<boolean> {
  const p = envelope.payload as {
    betId?: string;
    userId?: string;
    username?: string;
    roundId?: string;
    game?: string;
    amount?: string;
    multiplier?: string;
    payout?: string;
    status?: unknown;
  };
  if (!p.betId || !p.userId || !p.roundId || !isBetStatus(p.status)) return false;
  await repo.record({
    betId: p.betId,
    userId: p.userId,
    username: p.username ?? null,
    roundId: p.roundId,
    game: p.game ?? "crash",
    amount: p.amount ?? "0",
    multiplier: p.multiplier ?? null,
    payout: p.payout ?? "0",
    status: p.status,
    settledAt: envelope.publishedAt,
  });
  return true;
}
