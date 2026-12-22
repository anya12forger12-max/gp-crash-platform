import { describe, it, expect } from "vitest";
import type { EventEnvelope } from "@gp/event-bus";

import { createBetSettledConsumer } from "../src/consumer.js";
import { FakeVipRepository } from "./fake-repo.js";

type SettledBet = { userId: string; amount: string; payout?: string; status: string };
const envelope = (id: string): EventEnvelope<SettledBet> => ({
  id,
  type: "bet.settled",
  publishedAt: "2026-01-01T00:00:00.000Z",
  payload: {
    userId: "aaaaaaaa-1111-4111-8111-aaaaaaaa1111",
    amount: "100.00000000",
    payout: "60.00000000",
    status: "cashed_out",
  },
});

describe("VIP settled-bet consumer", () => {
  it("accrues once per envelope id, ignoring redeliveries", async () => {
    const repo = new FakeVipRepository();
    const consume = createBetSettledConsumer(repo);
    const event = envelope("01JREPLAYENVELOPE0000001");

    await consume(event);
    const first = { ...repo.progress.get(event.payload.userId)! };
    expect(first.totalWagered).toBe("100.00000000");
    expect(Number(first.rakebackAccrued)).toBeGreaterThan(0);

    await consume(event);
    expect(repo.progress.get(event.payload.userId)).toEqual(first);
    expect(repo.processedEvents.size).toBe(1);
  });

  it("accrues wagering for losing bets, but ignores cancellations", async () => {
    const repo = new FakeVipRepository();
    const consume = createBetSettledConsumer(repo);

    await consume({
      ...envelope("01JLOSTBET000000000000001"),
      payload: { ...envelope("x").payload, payout: "0.00000000", status: "lost" },
    });
    expect(repo.progress.get(envelope("x").payload.userId)?.totalWagered).toBe("100.00000000");
    expect(repo.progress.get(envelope("x").payload.userId)?.rakebackAccrued).toBe("1.00000000");

    const cancelledUser = "bbbbbbbb-1111-4111-8111-bbbbbbbb1111";
    await consume({
      ...envelope("01JCANCELLED00000000000001"),
      payload: { userId: cancelledUser, amount: "100.00000000", status: "cancelled" },
    });
    expect(repo.progress.has(cancelledUser)).toBe(false);
  });

  it("accrues rakeback only on the retained edge of paid bets", async () => {
    const repo = new FakeVipRepository();
    const consume = createBetSettledConsumer(repo);
    const user = "cccccccc-1111-4111-8111-cccccccc1111";

    await consume({
      ...envelope("01JPARTIAL0000000000000001"),
      payload: { userId: user, amount: "100.00000000", payout: "60.00000000", status: "cashed_out" },
    });
    expect(repo.progress.get(user)?.totalWagered).toBe("100.00000000");
    expect(repo.progress.get(user)?.rakebackAccrued).toBe("0.40000000");

    await consume({
      ...envelope("01JOVERPAID000000000000001"),
      payload: { userId: user, amount: "100.00000000", payout: "150.00000000", status: "cashed_out" },
    });
    expect(repo.progress.get(user)?.totalWagered).toBe("200.00000000");
    expect(repo.progress.get(user)?.rakebackAccrued).toBe("0.40000000");
    expect(repo.processedEvents.size).toBe(2);
  });
});
