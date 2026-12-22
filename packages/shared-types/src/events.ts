import type { Money } from "./money.js";

/**
 * A poker table as one recipient may see it.
 *
 * The game service builds this from its per-viewer table view before
 * publishing: `poker.table` carries the spectator shape (every `holeCards`
 * null) to the room, and `poker.hand` carries each seat's own shape to that
 * seat alone. Structural on purpose -- the game service's view type is
 * assignable to this, so a drift between the two fails typecheck at the
 * publish site rather than at a client.
 */
export interface PokerTableSnapshot {
  status: "waiting" | "playing" | "showdown" | "complete";
  round: number;
  roundName: "pre_flop" | "flop" | "turn" | "river" | null;
  handNo: number;
  potChips: number;
  community: number[];
  toAct: string | null;
  seats: Array<{ userId: string; folded: boolean; posts: number; holeCards: number[] | null }>;
  result: Array<{ userId: string; chips: number }> | null;
}

/**
 * Internal event bus payloads (docs/specs/04_REALTIME_EVENTS.md).
 * Event names are the Redis Stream keys.
 */
export type InternalEvent =
  | { type: "user.registered"; payload: { userId: string; username: string; referralCode?: string; deviceId: string } }
  | { type: "user.login"; payload: { userId: string; deviceId: string; ip: string } }
  | { type: "session.revoked"; payload: { userId: string } }
  | { type: "round.waiting"; payload: { roundId: string; game: string; serverSeedHash: string; startsAt: string } }
  | { type: "round.started"; payload: { roundId: string; startedAt: string } }
  | { type: "round.tick"; payload: { roundId: string; multiplier: Money; elapsedMs: number } }
  | { type: "round.crashed"; payload: { roundId: string; crashPoint: Money } }
  | { type: "round.settled"; payload: { roundId: string; game: string; voided?: boolean } }
  | {
      type: "round.revealed";
      payload: {
        roundId: string;
        crashPoint: Money;
        serverSeedHash: string;
        serverSeed: string;
        clientSeed: string;
        nonce: number;
      };
    }
  | {
      type: "bet.placed";
      payload: { betId: string; userId: string; username: string; roundId: string; game: string; amount: Money; panel?: "f" | "s" };
    }
  | {
      type: "bet.settled";
      payload: {
        betId: string;
        userId: string;
        username: string;
        roundId: string;
        game: string;
        amount: Money;
        multiplier: Money;
        payout: Money;
        status: "cashed_out" | "lost" | "cancelled";
        /**
         * Stable business id for consumers that dedupe on the payload rather
         * than on the EventBus envelope's per-publish ULID. Blackjack's single
         * authoritative settlement sets it; legacy publishers may omit it.
         */
        eventId?: string;
      };
    }
  | { type: "poker.table"; payload: { tableId: string; view: PokerTableSnapshot } }
  | { type: "poker.hand"; payload: { tableId: string; userId: string; view: PokerTableSnapshot } }
  | { type: "wallet.updated"; payload: { userId: string; balance: Money } }
  | { type: "wallet.closed"; payload: { userId: string } }
  | { type: "payment.confirmed"; payload: { paymentId: string; userId: string; direction: string; amount: Money; currency: string } }
  | { type: "withdrawal.reviewed"; payload: { paymentId: string; decision: "approved" | "rejected"; adminId: string } }
  | { type: "config.updated"; payload: { key: string; value: unknown } };

export type InternalEventType = InternalEvent["type"];

export function isInternalEvent(value: unknown): value is InternalEvent {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown };
  return typeof v.type === "string" && v.type.length > 0;
}