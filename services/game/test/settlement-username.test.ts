import { describe, expect, it, vi } from "vitest";
import type { PublishEvent } from "../src/engine.js";
import { HttpUsernameLookup, cachedUsernameLookup, withSettlementUsername } from "../src/user-lookup.js";

const event = (userId: string, username?: string): Record<string, unknown> => ({
  betId: "bet-1",
  userId,
  roundId: "round-1",
  game: "crash",
  amount: "10.00000000",
  multiplier: "2.00000000",
  payout: "20.00000000",
  status: "cashed_out",
  ...(username === undefined ? {} : { username }),
});

describe("settlement username contract", () => {
  it("adds the authoritative username to every bet.settled publish", async () => {
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const publish: PublishEvent = async (type, payload) => {
      sent.push({ type, payload });
    };
    const lookup = { lookup: vi.fn(async (userId: string) => `name-${userId}`) };

    await withSettlementUsername(publish, lookup)("bet.settled", event("user-1"));

    expect(lookup.lookup).toHaveBeenCalledWith("user-1");
    expect(sent[0]?.payload.username).toBe("name-user-1");
  });

  it("leaves non-settlement events and already enriched replays untouched", async () => {
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const publish: PublishEvent = async (type, payload) => {
      sent.push({ type, payload });
    };
    const lookup = { lookup: vi.fn(async () => "lookup-result") };
    const decorated = withSettlementUsername(publish, lookup);

    await decorated("round.crashed", { roundId: "round-1", crashPoint: "2.00" });
    await decorated("bet.settled", event("user-1", "original"));

    expect(lookup.lookup).not.toHaveBeenCalled();
    expect(sent[0]?.payload).not.toHaveProperty("username");
    expect(sent[1]?.payload.username).toBe("original");
  });

  it("never blocks a settlement when Auth is unavailable", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const publish: PublishEvent = async (_type, payload) => {
      sent.push(payload);
    };
    const lookup = { lookup: vi.fn(async () => Promise.reject(new Error("auth down"))) };

    await expect(withSettlementUsername(publish, lookup)("bet.settled", event("user-1"))).resolves.toBeUndefined();
    expect(sent[0]?.username).toBe("");
  });

  it("reads Auth's service-token response and caches short-lived results", async () => {
    const seen: Array<{ url: string; headers: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
      seen.push({ url, headers: init?.headers });
      return {
        ok: true,
        json: async () => ({ data: { user: { username: "alice" } } }),
      } as Response;
    });
    const http = new HttpUsernameLookup("http://auth:3001/", "service-token", fetchImpl as unknown as typeof fetch);
    const cached = cachedUsernameLookup(http, 60_000, () => 1_000);

    expect(await cached.lookup("user-1")).toBe("alice");
    expect(await cached.lookup("user-1")).toBe("alice");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(seen[0]?.url).toBe("http://auth:3001/internal/users/user-1");
    expect(seen[0]?.headers).toEqual({ "x-service-token": "service-token" });
  });
});
