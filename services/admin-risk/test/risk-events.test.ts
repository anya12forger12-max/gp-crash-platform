import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@gp/event-bus";
import { FakeAdminRiskRepository } from "./fake-repo.js";
import { abnormalWinFlagId, onBetSettled } from "../src/risk-events.js";

const event = (payload: Record<string, unknown>): EventEnvelope<Record<string, unknown>> => ({
  id: "event-1",
  type: "bet.settled",
  payload,
  publishedAt: new Date().toISOString(),
});

const cashout = event({
  userId: "00000000-0000-4000-8000-000000000001",
  roundId: "round-1",
  betId: "bet-1",
  multiplier: "25.00",
  status: "cashed_out",
});

describe("abnormal_win risk flags", () => {
  it("uses one deterministic flag id per bet", () => {
    expect(abnormalWinFlagId("bet-1")).toBe(abnormalWinFlagId("bet-1"));
    expect(abnormalWinFlagId("bet-1")).not.toBe(abnormalWinFlagId("bet-2"));
    expect(abnormalWinFlagId("bet-1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("flags an at-least-once redelivery only once", async () => {
    const repo = new FakeAdminRiskRepository();
    await onBetSettled({ repo }, cashout);
    await onBetSettled({ repo }, cashout);
    expect(repo.flags).toHaveLength(1);
    expect(repo.flags[0]!.id).toBe(abnormalWinFlagId("bet-1"));
    expect(repo.flags[0]!.details).toMatchObject({ betId: "bet-1", roundId: "round-1", threshold: 20 });
  });

  it("respects a configured threshold and ignores losing bets", async () => {
    const repo = new FakeAdminRiskRepository();
    repo.config.set("abnormal_win_multiplier_min", 50);
    await onBetSettled({ repo }, cashout);
    expect(repo.flags).toHaveLength(0);
    await onBetSettled({ repo }, event({ ...(cashout.payload ?? {}), status: "lost" }));
    expect(repo.flags).toHaveLength(0);
  });
});
