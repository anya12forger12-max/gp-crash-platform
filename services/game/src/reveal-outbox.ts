import type { Redis } from "ioredis";
import type { Money } from "@gp/shared-types";

/**
 * Durable record of a seed disclosure whose authoritative DB reveal has
 * already happened. A crash between `server_seeds.revealed = true` and the
 * `round.revealed` event used to lose the only publication of the deciding
 * tuple; clients relying on the reveal frame never saw it. The outbox is
 * appended *before* the best-effort publish, so a second failure still leaves
 * a replayable record. Reveal frames are idempotent by roundId downstream.
 */
export const REVEAL_OUTBOX_KEY = "outbox:reveals";

export interface RevealOutboxItem {
  roundId: string;
  serverSeedId: string;
  serverSeedHash: string;
  serverSeed: string;
  clientSeed: string;
  nonce: string;
  crashPoint: Money;
  timestamp: string;
}

export type PublishReveal = (type: "round.revealed", payload: Record<string, unknown>) => Promise<unknown>;

export function revealEvent(item: RevealOutboxItem): Record<string, unknown> {
  return {
    roundId: item.roundId,
    crashPoint: item.crashPoint,
    serverSeedHash: item.serverSeedHash,
    serverSeed: item.serverSeed,
    clientSeed: item.clientSeed,
    nonce: Number(item.nonce),
  };
}

/** Never replay a malformed or partially written record as an authoritative reveal. */
export function parseRevealOutboxItem(raw: string): RevealOutboxItem | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const item = parsed as Partial<RevealOutboxItem>;
  const required = [
    item.roundId,
    item.serverSeedId,
    item.serverSeedHash,
    item.serverSeed,
    item.clientSeed,
    item.nonce,
    item.crashPoint,
    item.timestamp,
  ];
  if (!required.every((field) => typeof field === "string")) return null;
  if (!Number.isFinite(Number(item.nonce))) return null;
  return item as RevealOutboxItem;
}

/** Append first, then publish; neither Redis nor the bus may turn a settled round into an error. */
export async function durableRevealFanOut(
  redis: Redis,
  item: RevealOutboxItem,
  publish: PublishReveal,
  log: (message: string) => void,
): Promise<void> {
  try {
    await redis.lpush(REVEAL_OUTBOX_KEY, JSON.stringify(item));
  } catch (err) {
    log(`reveal outbox append failed for ${item.roundId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    await publish("round.revealed", revealEvent(item));
  } catch (err) {
    log(`reveal retry publish failed for ${item.roundId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
