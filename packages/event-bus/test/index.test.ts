import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus, toStreamKey } from "@gp/event-bus";
import { Redis } from "ioredis";

/**
 * DB 15 is reserved for these integration tests. The old default (DB 0) shared
 * the same database as a locally running stack, so a test run could delete or
 * observe real event streams. An explicit REDIS_URL is respected, but is the
 * caller's responsibility: cleanup below only runs on the dedicated test DB.
 */
const DEFAULT_TEST_REDIS_URL = "redis://127.0.0.1:6379/15";
const REDIS_URL = process.env.REDIS_URL ?? DEFAULT_TEST_REDIS_URL;
const IS_DEDICATED_TEST_DB = REDIS_URL === DEFAULT_TEST_REDIS_URL;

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

/** Remove only the key prefixes EventBus owns, so a test run leaves no streams behind. */
async function cleanupRedis(): Promise<void> {
  if (!IS_DEDICATED_TEST_DB) return;
  const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await client.connect();
    for (const pattern of ["events:*", "dlq:*", "event:seen:*"]) {
      const keys = await client.keys(pattern);
      if (keys.length) await client.del(...keys);
    }
  } finally {
    client.disconnect();
  }
}

const redisAvailable = await redisReachable(REDIS_URL);
if (!redisAvailable) {
  console.warn(
    `[event-bus] skipping integration tests: no Redis at ${REDIS_URL}.\n` +
      `           Start one with: docker run -d -p 6379:6379 redis:7-alpine redis-server --appendonly no`,
  );
}

describe.skipIf(!redisAvailable)("event-bus (integration: requires redis on localhost)", () => {
  let bus: EventBus;
  const GROUP = `test-${process.pid}`;
  const CONSUMER = `c-${process.pid}`;

  beforeEach(async () => {
    await cleanupRedis();
    bus = new EventBus(REDIS_URL);
  });

  afterEach(async () => {
    await bus.close();
    await cleanupRedis();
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

  it("unsubscribing one channel leaves other channel listeners intact", async () => {
    const suffix = `${process.pid}-${Date.now()}`;
    const firstChannel = `round.first.${suffix}`;
    const secondChannel = `round.second.${suffix}`;
    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    const unsubFirst = await bus.subscribeChannel(firstChannel, firstHandler);
    const unsubSecond = await bus.subscribeChannel(secondChannel, secondHandler);
    try {
      await new Promise((r) => setTimeout(r, 50));
      await unsubFirst();
      await bus.publishChannel(secondChannel, { roundId: "r2" });
      await new Promise((r) => setTimeout(r, 200));
      expect(firstHandler).not.toHaveBeenCalled();
      expect(secondHandler).toHaveBeenCalledWith({ roundId: "r2" });
    } finally {
      await unsubSecond();
    }
  });

  it("subscribe consumes a published event via consumer group (uses fresh stream)", async () => {
    const type = `user.registered.${Date.now()}` as any;
    const handler = vi.fn();
    const stop = await bus.subscribe(
      (e) => {
        handler(e);
      },
      [type],
      { group: GROUP, consumer: CONSUMER }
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

  it("reclaims an entry left pending by a process that died before ACK", async () => {
    // Fresh stream/group so no other test's pending entries can be claimed.
    const type = `bet.settled.${Date.now()}` as any;
    const streamKey = toStreamKey(type);
    const group = `reclaim-group-${Date.now()}`;
    const consumer = `restarted-worker-${Date.now()}`;
    const betId = `bet-left-pending-${Date.now()}`;
    const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });

    try {
      await bus.publish(type, { betId });
      // Simulate death AFTER XREADGROUP but BEFORE XACK: the entry is pending
      // and owned by the consumer name the restarted process will reuse.
      await client.xgroup("CREATE", streamKey, group, "0", "MKSTREAM");
      const delivered = await client.xreadgroup(
        "GROUP", group, consumer, "COUNT", 1, "STREAMS", streamKey, ">"
      );
      expect(delivered).not.toBeNull();
      const before = (await client.xpending(streamKey, group)) as unknown as [number, ...unknown[]];
      expect(before[0]).toBe(1);

      const handler = vi.fn();
      const markProcessed = vi.fn();
      const restarted = new EventBus(REDIS_URL);
      const stop = await restarted.subscribe(handler, [type], {
        group,
        consumer,
        markProcessed,
        blockMs: 50,
        pendingIdleMs: 0,
        reclaimIntervalMs: 600_000, // prove the STARTUP path does the work
      });

      for (let i = 0; i < 100 && handler.mock.calls.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]![0].payload).toMatchObject({ betId });
      // Reclaim is not a blind ACK: processing succeeded first.
      expect(markProcessed).toHaveBeenCalledTimes(1);
      const after = (await client.xpending(streamKey, group)) as unknown as [number, ...unknown[]];
      expect(after[0]).toBe(0);

      await stop();
      await restarted.close();
    } finally {
      await client.del(streamKey);
      await client.quit();
    }
  });

  it("pushes failures to the DLQ stream", async () => {
    const type = "bet.placed" as const;
    const handler = vi.fn().mockRejectedValue(new Error("boom"));
    const stop = await bus.subscribe(
      (e) => handler(e),
      [type],
      { group: `${GROUP}-dlq`, consumer: `${CONSUMER}-dlq`, maxRetries: 1 }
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
});