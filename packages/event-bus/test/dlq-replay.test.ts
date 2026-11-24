import { describe, expect, it } from "vitest";
import type Redis from "ioredis";
import { EventBus, type EventEnvelope } from "@gp/event-bus";

type StreamEntry = [string, string[]];

/**
 * Deterministic in-memory stand-in for the four Redis connections EventBus
 * uses. Only the stream commands needed by publish/read/replay are modelled;
 * the real-Redis suite in index.test.ts covers consumer groups and Pub/Sub.
 */
class FakeRedis {
  readonly streams = new Map<string, StreamEntry[]>();
  private sequence = 0;

  async xadd(...args: unknown[]): Promise<string> {
    const key = String(args[0]);
    let index = 1;
    if (args[index] === "MAXLEN") index += 3; // MAXLEN ~ <count>
    const requestedId = String(args[index]);
    index += 1;
    const fields: string[] = [];
    while (index < args.length) {
      fields.push(String(args[index]), String(args[index + 1] ?? ""));
      index += 2;
    }
    const id = requestedId === "*" ? `stream-${this.sequence++}` : requestedId;
    const entries = this.streams.get(key) ?? [];
    entries.push([id, fields]);
    this.streams.set(key, entries);
    return id;
  }

  async xrange(...args: unknown[]): Promise<StreamEntry[]> {
    const key = String(args[0]);
    const start = String(args[1]);
    const end = String(args[2]);
    let entries = this.streams.get(key) ?? [];
    if (start !== "-" || end !== "+") entries = entries.filter(([id]) => id >= start && id <= end);
    if (args[3] === "COUNT") entries = entries.slice(0, Number(args[4]));
    return entries.map(([id, fields]) => [id, [...fields]]);
  }

  async xdel(key: string, ...ids: string[]): Promise<number> {
    const entries = this.streams.get(key) ?? [];
    const remaining = entries.filter(([id]) => !ids.includes(id));
    this.streams.set(key, remaining);
    return entries.length - remaining.length;
  }

  async xlen(key: string): Promise<number> {
    return (this.streams.get(key) ?? []).length;
  }

  async ping(): Promise<string> {
    return "PONG";
  }

  async quit(): Promise<string> {
    return "OK";
  }
}

function envelope(id: string, payload: Record<string, unknown> = { betId: "b1" }): EventEnvelope {
  return { id, type: "bet.placed", payload, publishedAt: "2026-11-24T00:00:00.000Z" };
}

function decode(entries: StreamEntry[]): Array<EventEnvelope & { error?: string }> {
  return entries.map(([, fields]) => JSON.parse(fields[1] ?? "{}") as EventEnvelope & { error?: string });
}

describe("event-bus DLQ replay (in-memory)", () => {
  it("reads a dead letter, replays the original envelope, and clears the DLQ", async () => {
    const redis = new FakeRedis();
    let sequence = 0;
    const bus = new EventBus(
      "redis://unused",
      { producer: redis as unknown as Redis, consumer: redis as unknown as Redis, pub: redis as unknown as Redis, sub: redis as unknown as Redis },
      () => `evt-${++sequence}`,
    );
    const original = envelope("evt-original");
    await bus.publishToDlq("bet.placed", original, new Error("handler exploded"));

    const listed = await bus.readDlq("bet.placed");
    expect(listed).toHaveLength(1);
    expect(listed[0]!.envelope).toMatchObject({ id: "evt-original", error: "Error: handler exploded" });
    expect(await bus.dlqLength("bet.placed")).toBe(1);

    const result = await bus.replayDlq("bet.placed");
    expect(result.replayed).toEqual([listed[0]!.streamId]);
    expect(await bus.dlqLength("bet.placed")).toBe(0);
    expect(decode(await redis.xrange("events:bet.placed", "-", "+"))).toEqual([original]);

    // A replay is destructive by design: calling it again cannot double-deliver.
    expect(await bus.replayDlq("bet.placed")).toEqual({ replayed: [], skipped: [] });
    expect(decode(await redis.xrange("events:bet.placed", "-", "+"))).toHaveLength(1);
    await bus.close();
  });

  it("skips unknown ids and malformed envelopes without touching the stream", async () => {
    const redis = new FakeRedis();
    const bus = new EventBus(
      "redis://unused",
      { producer: redis as unknown as Redis, consumer: redis as unknown as Redis, pub: redis as unknown as Redis, sub: redis as unknown as Redis },
      () => "evt-malformed",
    );
    await redis.xadd("dlq:bet.placed", "MAXLEN", "~", "10000", "*", "envelope", "{not json");

    expect(await bus.replayDlq("bet.placed", ["stream-999"])).toEqual({ replayed: [], skipped: ["stream-999"] });
    const listed = await bus.readDlq("bet.placed");
    expect(listed).toEqual([]); // malformed rows are never decoded into a replayable envelope
    expect(await bus.dlqLength("bet.placed")).toBe(1);
    expect(decode(await redis.xrange("events:bet.placed", "-", "+"))).toEqual([]);
    await bus.close();
  });
});
