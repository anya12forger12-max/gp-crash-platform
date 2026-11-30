import { createHash } from "node:crypto";
import type { EventEnvelope } from "@gp/event-bus";
import type { AdminRiskRepository } from "./repo.js";

/**
 * Stable id for one abnormal-win flag per settled bet.
 *
 * `bet.settled` is delivered at least once by the Redis Streams outbox. A fresh
 * uuid on every delivery created duplicate flags for the same bet; the flag id
 * is therefore derived from the business key so a redelivery is a no-op at the
 * repository's primary key.
 */
export function abnormalWinFlagId(betId: string): string {
  const hash = createHash("sha256").update(`abnormal_win:${betId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export interface AbnormalWinConfig {
  repo: Pick<AdminRiskRepository, "getConfig" | "createFlag">;
}

/** Consumer body, extracted so redelivery behaviour can be tested without Redis. */
export async function onBetSettled({ repo }: AbnormalWinConfig, envelope: EventEnvelope): Promise<void> {
  const p = envelope.payload as {
    userId?: string;
    roundId?: string;
    betId?: string;
    multiplier?: string;
    status?: string;
  };
  if (p.status !== "cashed_out" || !p.betId || !p.userId) return;
  const config = await repo.getConfig("abnormal_win_multiplier_min");
  const threshold = typeof config === "number" && config > 0 ? config : 20;
  const multiplier = Number(p.multiplier);
  if (!Number.isFinite(multiplier) || multiplier < threshold) return;
  await repo.createFlag({
    id: abnormalWinFlagId(p.betId),
    userId: p.userId,
    type: "abnormal_win",
    details: { betId: p.betId, roundId: p.roundId ?? null, multiplier: String(p.multiplier), threshold },
  });
}
