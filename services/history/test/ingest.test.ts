import { describe, it, expect } from "vitest";
import type { EventEnvelope } from "@gp/event-bus";
import { recordSettlement } from "../src/ingest.js";
import { FakeHistoryRepository } from "./fake-repo.js";

const envelope = (payload: Record<string, unknown>, publishedAt = "2026-11-27T12:00:00.000Z"): EventEnvelope => ({
  id: "evt-1",
  type: "bet.settled",
  payload,
  publishedAt,
});

describe("bet.settled ingestion", () => {
  it("persists the publication time as settled_at", async () => {
    const repo = new FakeHistoryRepository();
    const publishedAt = "2026-11-27T12:34:56.789Z";

    const recorded = await recordSettlement(
      repo,
      envelope(
        {
          betId: "bet-1",
          userId: "user-1",
          username: "alice",
          roundId: "round-1",
          amount: "10",
          multiplier: "2.00",
          payout: "20",
          status: "cashed_out",
        },
        publishedAt,
      ),
    );

    expect(recorded).toBe(true);
    expect(repo.bets).toHaveLength(1);
    expect(repo.bets[0]?.settledAt).toBe(publishedAt);
    // 04_REALTIME_EVENTS.md requires username on bet.settled; the masked
    // leaderboard is meaningless if History silently stores null for it.
    expect(repo.bets[0]?.username).toBe("alice");
  });

  it("ignores malformed settlements instead of writing an unusable row", async () => {
    const repo = new FakeHistoryRepository();
    expect(await recordSettlement(repo, envelope({ betId: "bet-1", status: "cashed_out" }))).toBe(false);
    expect(repo.bets).toHaveLength(0);
  });
});
