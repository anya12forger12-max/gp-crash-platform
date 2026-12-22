import type { EventEnvelope } from "@gp/event-bus";
import Decimal from "decimal.js";

import type { VipRepository } from "./repo.js";
import { currentTier, houseEdgeFor, rakebackFor } from "./vip.js";

type SettledBet = {
  userId?: string;
  amount?: string;
  payout?: string;
  status?: string;
  multiplier?: string;
};

/**
 * VIP accrual for a settled bet.
 *
 * The bus is at-least-once. Claiming the envelope id and writing the counters is
 * one repository transaction, so a redelivery cannot accrue rakeback twice; a
 * crash after the write but before the ack simply replays and is skipped.
 * Kept out of index.ts so the replay path can be tested without Redis.
 */
export function createBetSettledConsumer(repo: VipRepository) {
  return async (envelope: EventEnvelope): Promise<void> => {
    const p = envelope.payload as SettledBet | null;
    // 05_SERVICE_LOGIC.md accrues wagering on every settled stake except
    // cancellations. A lost stake still wagered money and must move tiers.
    if (!p?.userId || !p.status || p.status === "cancelled") return;
    const tiers = await repo.listTiers();
    if (tiers.length === 0) return;

    const progress = await repo.getProgress(p.userId);
    const tier = currentTier(tiers, progress?.totalWagered ?? "0");
    const amount = p.amount ?? "0";
    // Legacy settlements omit `payout`; treating it as zero keeps their accrual
    // unchanged while a real lost bet is always payout 0. An overpaid cash-out
    // has no retained edge and earns no rakeback.
    const payout = p.payout ?? "0";
    const rakeback = rakebackFor(houseEdgeFor(amount, payout), tier.rakebackPercent);
    await repo.accrueSettledBet({
      eventId: envelope.id,
      userId: p.userId,
      amount,
      rakeback: new Decimal(rakeback).gt(0) ? rakeback : "0",
      baseTierId: tiers[0]!.id,
    });
  };
}
