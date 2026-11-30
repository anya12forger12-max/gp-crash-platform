import { describe, expect, it } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import {
  REVEAL_OUTBOX_KEY,
  durableRevealFanOut,
  parseRevealOutboxItem,
  revealEvent,
  type RevealOutboxItem,
} from "../src/reveal-outbox.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";

const CONFIG: RoundEngineConfig = {
  gameCode: "crash",
  bettingWindowMs: 10,
  tickIntervalMs: 100,
  houseEdge: 0.01,
  minBet: "1",
  maxBet: "100",
  maxPayout: "1000000",
  gapMs: 1,
};

const item: RevealOutboxItem = {
  roundId: "01J00000000000000000000000",
  serverSeedId: "01J00000000000000000000001",
  serverSeedHash: "a".repeat(64),
  serverSeed: "b".repeat(64),
  clientSeed: "client",
  nonce: "7",
  crashPoint: "2.5",
  timestamp: new Date().toISOString(),
};

describe("reveal outbox", () => {
  it("appends before publishing and validates replay records", async () => {
    const redis = new RedisMock() as unknown as TypeRedis;
    const calls: string[] = [];
    await durableRevealFanOut(
      redis,
      item,
      async (type, payload) => {
        expect(await redis.llen(REVEAL_OUTBOX_KEY)).toBe(1);
        calls.push(type);
        expect(payload).toMatchObject({ roundId: item.roundId, nonce: 7, serverSeed: item.serverSeed });
      },
      () => undefined,
    );
    expect(calls).toEqual(["round.revealed"]);
    expect(parseRevealOutboxItem(JSON.stringify(item))).toEqual(item);
    expect(parseRevealOutboxItem("{")).toBeNull();
    expect(parseRevealOutboxItem(JSON.stringify({ ...item, nonce: "n/a" }))).toBeNull();
    expect(revealEvent(item).serverSeedHash).toBe(item.serverSeedHash);
  });

  it("keeps a replayable record when the reveal publish fails", async () => {
    const redis = new RedisMock() as unknown as TypeRedis;
    await redis.flushall();
    const logs: string[] = [];
    await durableRevealFanOut(
      redis,
      item,
      async () => {
        throw new Error("bus down");
      },
      (msg) => logs.push(msg),
    );
    expect(logs.join(" ")).toContain("reveal retry publish failed");
    const raw = await redis.lrange(REVEAL_OUTBOX_KEY, 0, -1);
    expect(raw).toHaveLength(1);
    expect(parseRevealOutboxItem(raw[0]!)).toEqual(item);
  });

  it("survives a bus failure at the post-settlement reveal boundary", async () => {
    const repo = new FakeGameRepository();
    const redis = new RedisMock() as unknown as TypeRedis;
    await redis.flushall();
    const published: string[] = [];
    let t = 0;
    const base = Date.now();
    const engine = new CrashRoundEngine({
      repo,
      redis,
      config: CONFIG,
      wallet: new FakeWalletClient(),
      publish: async (type) => {
        if (type === "round.revealed") throw new Error("bus down");
        published.push(type);
        return { streamKey: `events:${type}`, id: "1" };
      },
      publishChannel: async () => undefined,
      now: () => base + t,
      sleep: async (ms) => { t += ms; },
      log: () => undefined,
    });

    await engine.runOneRound();

    expect(published).toContain("round.crashed");
    expect(published).not.toContain("round.revealed");
    const raw = await redis.lrange(REVEAL_OUTBOX_KEY, 0, -1);
    expect(raw).toHaveLength(1);
    const saved = parseRevealOutboxItem(raw[0]!);
    expect(saved?.serverSeed).toBeTruthy();
    expect(saved?.roundId).toBeTruthy();
  });
});
