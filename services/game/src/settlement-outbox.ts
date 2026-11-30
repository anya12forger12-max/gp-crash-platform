import type { Redis } from "ioredis";
import type { Money } from "@gp/shared-types";

/**
 * Durable record of a settlement that is already final in Postgres (and, for a
 * win, in the wallet) but whose `bet.settled` fan-out may not have reached the
 * event bus. A former leader can lose its lease after the irreversible claim;
 * throwing at that point used to silently drop the event. Every terminal
 * settlement now records the event here before retrying it, and `/internal/outbox/replay`
 * republishes it later with betId-level consumer dedupe.
 */
export const SETTLEMENT_OUTBOX_KEY = "outbox:settlements";

export type SettlementStatus = "cashed_out" | "lost" | "cancelled";

export interface SettlementOutboxItem {
  betId: string;
  userId: string;
  roundId: string;
  amount: Money;
  multiplier: Money;
  payout: Money;
  status: SettlementStatus;
  game: string;
  timestamp: string;
}

export type PublishSettlement = (type: "bet.settled", payload: Record<string, unknown>) => Promise<unknown>;

/** The event-bus shape from 04_REALTIME_EVENTS.md; the timestamp is local bookkeeping. */
export function settlementEvent(item: SettlementOutboxItem): Record<string, unknown> {
  return {
    betId: item.betId,
    userId: item.userId,
    roundId: item.roundId,
    game: item.game,
    amount: item.amount,
    multiplier: item.multiplier,
    payout: item.payout,
    status: item.status,
    // Rewards advances win streaks and milestones from this flag, not from
    // `status`. Without it a replayed cashout would count as a loss even
    // though the wallet already paid it.
    won: item.status === "cashed_out",
  };
}

const STATUSES: ReadonlySet<string> = new Set<SettlementStatus>(["cashed_out", "lost", "cancelled"]);

/** Never publish a malformed outbox entry as if it were an authoritative settlement. */
export function parseSettlementOutboxItem(raw: string): SettlementOutboxItem | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const c = parsed as Partial<SettlementOutboxItem>;
  const required = [c.betId, c.userId, c.roundId, c.amount, c.multiplier, c.payout, c.game, c.status, c.timestamp];
  if (!required.every((field) => typeof field === "string")) return null;
  if (!STATUSES.has(c.status as string)) return null;
  return c as SettlementOutboxItem;
}

/**
 * Persist before retrying: a second publish failure must still leave a replayable
 * record. Both Redis and the bus may be unavailable, so neither failure is allowed
 * to turn an already-paid settlement into an error the player would retry.
 */
export async function durableSettlementFanOut(
  redis: Redis,
  item: SettlementOutboxItem,
  publish: PublishSettlement,
  log: (message: string) => void,
): Promise<void> {
  try {
    await redis.lpush(SETTLEMENT_OUTBOX_KEY, JSON.stringify(item));
  } catch (err) {
    log(`settlement outbox append failed for ${item.betId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    await publish("bet.settled", settlementEvent(item));
  } catch (err) {
    log(`settlement retry publish failed for ${item.betId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
