import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "@gp/event-bus";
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

describe.skipIf(!redisAvailable)("event-bus (integration: requires redis on localhost)", () => {
  let bus: EventBus;
  const GROUP = `test-${process.pid}`;
  const CONSUMER = `c-${process.pid}`;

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