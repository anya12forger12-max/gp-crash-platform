import Decimal from "decimal.js";
import type { VipRepository } from "./repo.js";
import { currentTier, rakebackFor } from "./vip.js";

export interface SettledBetPayload {
  betId?: string;
  userId?: string;
  /** The stake. Never a client-supplied amount. */
  amount?: string;
  /** Present on real events, but intentionally not used for accrual: the spec
   * applies the configured house edge to the stake for every settlement. */
  payout?: string;
  status?: string;
}

const ACCRUAL_STATUSES = new Set(["cashed_out", "lost"]);

/**
 * Apply one `bet.settled` envelope to VIP progress.
 *
 * The event bus is at-least-once and the game service republishes settlements
 * from its outbox, so the bet id is the ownership key. `applyBetEvent` inserts
 * that key and both progress updates in one transaction: a redelivery returns
 * false and mints nothing, while a crash mid-application rolls the whole thing
 * back so the next delivery can finish it.
 */
export async function applySettledBet(
  repo: VipRepository,
  payload: SettledBetPayload,
  houseEdge: string | number = "0.01",
): Promise<void> {
  if (!payload.betId || !payload.userId || !ACCRUAL_STATUSES.has(payload.status ?? "")) return;
  const amount = payload.amount ?? "0";
  const tiers = await repo.listTiers();
  if (tiers.length === 0) return;
  const existing = await repo.getProgress(payload.userId);
  if (!existing) await repo.ensureProgress(payload.userId, tiers[0]!.id);
  const progress = (await repo.getProgress(payload.userId))!;
  const tier = currentTier(tiers, progress.totalWagered);
  const rakeback = rakebackFor(amount, houseEdge, tier.rakebackPercent);
  await repo.applyBetEvent({
    betId: payload.betId,
    userId: payload.userId,
    amount,
    rakeback: new Decimal(rakeback).gt(0) ? rakeback : "0",
    baseTierId: tiers[0]!.id,
  });
}
