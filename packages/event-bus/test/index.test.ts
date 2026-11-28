import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus, isEventEnvelope } from "@gp/event-bus";
import { Redis } from "ioredis";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/**
 * These are true integration tests: they exercise Redis Streams, consumer groups
 * and Pub/Sub against a real server. Without one they fail with an opaque
 * `MaxRetriesPerRequestError` after a retry storm, which reads like a product bug
 * rather than a missing dependency.
 *
 * The probe runs at module load (top-level await) because `describe.skipIf` is
 * resolved during test collection, before any `beforeAll` hook would have run.
 */
async function redisReachable(url: string): Promise<boolean> {
  const probe = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    retryStrategy: () => null,
    lazyConnect: true,
  });
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const redisAvailable = await redisReachable(REDIS_URL);
if (!redisAvailable) {
  console.warn(
    `[event-bus] skipping integration tests: no Redis at ${REDIS_URL}.\n` +
      `           Start one with: docker run -d -p 6379:6379 redis:7-alpine redis-server --appendonly no`,
  );
}

describe("event envelope validation", () => {
  const valid = {
    id: "01J0000000000000000000000",
    type: "bet.placed",
    publishedAt: "2026-01-01T00:00:00.000Z",
    payload: { betId: "b1", amount: "1.00000000" },
  };

  it("accepts a well-formed envelope", () => {
    expect(isEventEnvelope(valid)).toBe(true);
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["a scalar", 42],
    ["a missing payload", { id: "i", type: "bet.placed", publishedAt: valid.publishedAt }],
    ["a string payload", { ...valid, payload: "not-an-object" }],
    ["an array payload", { ...valid, payload: [] }],
    ["a missing id", { ...valid, id: undefined }],
    ["a bad timestamp", { ...valid, publishedAt: "not-a-date" }],
    ["a missing type", { ...valid, type: undefined }],
  ])("rejects %s", (_label, value) => {
    expect(isEventEnvelope(value)).toBe(false);
  });
});

describe.skipIf(!redisAvailable)("event-bus (integration: requires redis on localhost)", () => {
  let bus: EventBus;
  const GROUP = `test-${process.pid}`;
  const CONSUMER = `c-${process.pid}`;
  // Production polls with BLOCK 5000; a short poll here keeps `bus.close()`
  // from waiting on an in-flight blocking XREADGROUP. Under a loaded CI runner
  // that 5 s wait occasionally exceeded the 10 s hook timeout.
  const FAST_POLL = { blockMs: 100 };

  beforeEach(() => {
    bus = new EventBus(REDIS_URL);
  });

  afterEach(async () => {
    await bus.close();
  });

  it("publishes an envelope to the event stream", async () => {
    // Isolate the stream: a real type such as `user.registered` is consumed by
    // running services, so a fake `userId: "u1"` fixture would poison their
    // stream and (before the wallet hardened its handler) kill the process.
    const type = `user.registered.test-${process.pid}` as any;
    const result = await bus.publish(type, { userId: "u1", username: "alice" });
    expect(result.streamKey).toBe(`events:${type}`);
    expect(result.id).not.toBe("SKIPPED");
  });

  it("publishChannel delivers to subscribeChannel", async () => {
    const handler = vi.fn();
    const unsub = await bus.subscribeChannel("round.tick", handler);
    await new Promise((r) => setTimeout(r, 50));
    await bus.publishChannel("round.tick", { roundId: "r1", multiplier: "1.50" });
    await new Promise((r) => setTimeout(r, 200));
    expect(handler).toHaveBeenCalledWith({ roundId: "r1", multiplier: "1.50" });
    await unsub();
  });

  it("subscribe consumes a published event via consumer group (uses fresh stream)", async () => {
    const type = `user.registered.${Date.now()}` as any;
    const handler = vi.fn();
    const stop = await bus.subscribe(
      (e) => {
        handler(e);
      },
      [type],
      { group: GROUP, consumer: CONSUMER, ...FAST_POLL }
    );
    await new Promise((r) => setTimeout(r, 100));
    const res = await bus.publish(type, { userId: "u1", username: "alice" });
    await new Promise((r) => setTimeout(r, 300));
    expect(res.id).not.toBe("SKIPPED");
    expect(handler).toHaveBeenCalledTimes(1);
    const envelope = handler.mock.calls[0]![0]!;
    expect(envelope.type).toBe(type);
    expect(envelope.payload).toMatchObject({ userId: "u1", username: "alice" });
    await stop();
  });

  it("pushes failures to the DLQ stream", async () => {
    const type = "bet.placed" as const;
    const handler = vi.fn().mockRejectedValue(new Error("boom"));
    const stop = await bus.subscribe(
      (e) => handler(e),
      [type],
      { group: `${GROUP}-dlq`, consumer: `${CONSUMER}-dlq`, maxRetries: 1, ...FAST_POLL }
    );
    await new Promise((r) => setTimeout(r, 100));
    await bus.publish(type, { betId: "b1" });
    await new Promise((r) => setTimeout(r, 300));
    expect(handler).toHaveBeenCalled();
    await stop();
    // allow pump to flush DLQ write, then verify
    await new Promise((r) => setTimeout(r, 150));
    const client = new (await import("ioredis")).default(REDIS_URL);
    const dlq = await client.xrange(`dlq:${type}`, "-", "+");
    await client.quit();
    expect(dlq.length).toBeGreaterThan(0);
  });

  it("quarantines a malformed envelope instead of handing it to a service", async () => {
    const type = `bet.placed.${Date.now()}` as any;
    const handler = vi.fn();
    const stop = await bus.subscribe(handler, [type], {
      group: `${GROUP}-malformed`,
      consumer: `${CONSUMER}-malformed`,
      ...FAST_POLL,
    });
    await new Promise((r) => setTimeout(r, 100));

    const client = new (await import("ioredis")).default(REDIS_URL);
    try {
      // A publisher bug (or an operator editing the stream) can put an envelope
      // with no payload on a live settlement stream.
      await client.xadd(`events:${type}`, "*", "envelope", JSON.stringify({ id: "x", type }));
      await new Promise((r) => setTimeout(r, 300));

      expect(handler).not.toHaveBeenCalled();
      const dlq = await client.xrange(`dlq:${type}`, "-", "+");
      expect(dlq.length).toBe(1);
    } finally {
      await client.quit();
      await stop();
    }
  });

  it("drops a non-object channel message instead of broadcasting it", async () => {
    const channel = `round.tick.test-${process.pid}`;
    const handler = vi.fn();
    const unsub = await bus.subscribeChannel(channel, handler);
    await new Promise((r) => setTimeout(r, 50));

    const client = new (await import("ioredis")).default(REDIS_URL);
    await client.publish(channel, "null");
    await client.publish(channel, "[1,2,3]");
    await client.publish(channel, JSON.stringify({ roundId: "r1", multiplier: "1.50" }));
    await new Promise((r) => setTimeout(r, 200));

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ roundId: "r1", multiplier: "1.50" });
    await client.quit();
    await unsub();
  });
});