import type { Money } from "./money.js";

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
  | {
      type: "bet.placed";
      payload: { betId: string; userId: string; username: string; roundId: string; game: string; amount: Money };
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
      };
    }
  | { type: "wallet.updated"; payload: { userId: string; balance: Money } }
  | { type: "payment.confirmed"; payload: { paymentId: string; userId: string; direction: string; amount: Money; currency: string } }
  | { type: "withdrawal.reviewed"; payload: { paymentId: string; decision: "approved" | "rejected"; adminId: string } }
  | { type: "config.updated"; payload: { key: string; value: unknown } };

export type InternalEventType = InternalEvent["type"];

export function isInternalEvent(value: unknown): value is InternalEvent {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown };
  return typeof v.type === "string" && v.type.length > 0;
}