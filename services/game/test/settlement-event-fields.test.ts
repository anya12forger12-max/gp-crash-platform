import { describe, expect, it } from "vitest";
import { settlementEvent, type SettlementOutboxItem } from "../src/settlement-outbox.js";

/**
 * Rewards and tournaments advance from the `won` flag on `bet.settled`; the
 * status alone is not enough for them. A replay from the durable outbox must
 * carry the same flag as the original publish, or a paid cashout replayed after
 * a crash would silently count as a loss.
 */

const item = (status: SettlementOutboxItem["status"]): SettlementOutboxItem => ({
  betId: "bet-1",
  userId: "user-1",
  roundId: "round-1",
  amount: "10.00000000",
  multiplier: "2.00000000",
  payout: status === "cashed_out" ? "20.00000000" : "0.00000000",
  status,
  game: "crash",
  timestamp: new Date().toISOString(),
});

describe("settlement event fields", () => {
  it("marks a cashout as a win on replay", () => {
    expect(settlementEvent(item("cashed_out"))).toMatchObject({
      status: "cashed_out",
      won: true,
      betId: "bet-1",
    });
  });

  it("does not mark losses or cancellations as wins", () => {
    expect(settlementEvent(item("lost"))).toMatchObject({ status: "lost", won: false });
    expect(settlementEvent(item("cancelled"))).toMatchObject({ status: "cancelled", won: false });
  });
});
