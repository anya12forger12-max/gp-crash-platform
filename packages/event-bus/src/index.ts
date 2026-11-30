import Redis from "ioredis";
import type { InternalEventType } from "@gp/shared-types";
import { monoidUlid } from "@gp/shared-types";

const STREAM_PREFIX = "events:";
const DLQ_PREFIX = "dlq:";
const SEEN_PREFIX = "event:seen:";

/** Cap on entries per event/DLQ stream. `~` makes the trim approximate. */
export const STREAM_MAXLEN = 10_000;

export interface PublishOptions {
  /** optional dedupe window: if an event with the same id was already seen, skip publish */
  dedupeWindowMs?: number;
}

export interface EventEnvelope<T = unknown> {
  id: string;
  type: InternalEventType | string;
  payload: T;
  publishedAt: string;
}

export interface PublishResult {
  streamKey: string;
  id: string;
}

export interface PublishChannelResult {
  channel: string;
}

/** One dead-lettered envelope plus the Redis stream id it was stored under. */
export interface DlqEntry<T = unknown> {
  streamId: string;
  envelope: EventEnvelope<T> & { error?: string };
}

export interface DlqReadOptions {
  start?: string;
  end?: string;
  /** Default 100, capped at 1000 per call. */
  count?: number;
}

export interface DlqReplayResult {
  replayed: string[];
  skipped: string[];
}

export interface ConsumerOptions {
  group: string;
  consumer: string;
  /** max retries before an event goes to dlq:{event} (default 5) */
  maxRetries?: number;
  blockMs?: number;
  batchSize?: number;
  /** idempotency store: return true if already processed (by event id / business id) */
  isProcessed?: (envelope: EventEnvelope) => Promise<boolean> | boolean;
  markProcessed?: (envelope: EventEnvelope) => Promise<void> | void;
  onError?: (err: unknown) => void;
  /**
   * A pending entry older than this may be claimed from another consumer name
   * (a process that died before ACK). Default 60s: lower risks stealing work
   * that is still being processed by a live worker.
   */
  pendingIdleMs?: number;
  /** How often the pump sweeps for pending entries. Default 30s. */
  reclaimIntervalMs?: number;
}

export interface EventBusConnections {
  producer?: Redis;
  consumer?: Redis;
  pub?: Redis;
  sub?: Redis;
}

export function toStreamKey(type: string): string {
  return `${STREAM_PREFIX}${type}`;
}

export function toDlqKey(type: string): string {
  return `${DLQ_PREFIX}${type}`;
}

function fieldsToObject(fields: string[]): Record<string, string> {
  const obj: Record<string, string> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const key = fields[i];
    if (key === undefined) break;
    obj[key] = fields[i + 1] ?? "";
  }
  return obj;
}

/**
 * Internal event bus over Redis Streams + consumer groups (durable internal
 * events, at-least-once with DLQ) plus Redis Pub/Sub channels for
 * high-frequency round.tick (best-effort, non-persisted).
 *
 * - publish(): XADD `events:<type>` with an envelope (id = ulid). The producer
 *   ALSO records `event:seen:<id>` for optional dedupeWindowMs.
 *
 * - subscribe(): XGROUP CREATE + XREADGROUP, acks on success, on failure the
 *   envelope is acked and pushed to `dlq:<type>` after maxRetries.
 *
 * - Channels (round.tick): publishChannel/subscribeChannel — high-frequency,
 *   NOT streamed, NOT durable. See docs/specs/04_REALTIME_EVENTS.md.
 *
 * Idempotency: every envelope carries a unique ulid id. Consumers MUST treat
 * redelivery safely — the PRODUCER dedupe window handles crash-before-xack
 * retries by the same envelope id within the window; cross-service consumers
 * use business ids in payload (userId + roundId + nonce) + isProcessed /
 * markProcessed for exactly-once effects.
 */
export class EventBus {
  private readonly producer: Redis;
  private readonly consumer: Redis;
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly ulidFactory: () => string;

  constructor(redisUrl: string, conns?: EventBusConnections, ulidFactory?: () => string) {
    this.producer = conns?.producer ?? new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.consumer = conns?.consumer ?? new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.pub = conns?.pub ?? new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.sub = conns?.sub ?? new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.ulidFactory = ulidFactory ?? monoidUlid;
  }

  /**
   * Liveness check for the durable side of the bus.
   *
   * Consumers use this for readiness: a service can be listening and still be
   * blind to every round event, which looks healthy and silently never pushes.
   */
  async ping(): Promise<boolean> {
    try {
      const res = await this.producer.ping();
      return res === "PONG";
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.producer.quit(), this.consumer.quit(), this.pub.quit(), this.sub.quit()]);
  }

  /** Publish an internal event to its stream. Returns the stream key + entry id. */
  async publish<TEvent extends InternalEventType>(
    type: TEvent,
    payload: Record<string, unknown>,
    options: PublishOptions = {}
  ): Promise<PublishResult> {
    const id = this.ulidFactory();
    if (options.dedupeWindowMs) {
      const seen = await this.consumer.get(`${SEEN_PREFIX}${id}`);
      if (seen) return { streamKey: toStreamKey(type), id: "SKIPPED" };
    }
    const envelope: EventEnvelope = {
      id,
      type,
      payload: payload as Record<string, unknown>,
      publishedAt: new Date().toISOString(),
    };
    const streamKey = toStreamKey(type);
    // XADD takes its trimming options *before* the id: `XADD key [MAXLEN ...] *
    // field value`. Putting MAXLEN after the pair makes Redis read a third
    // field name with no value, and every durable publish in the platform dies
    // with "wrong number of arguments for 'xadd'".
    const messageId = await this.producer.xadd(
      streamKey,
      "MAXLEN",
      "~",
      String(STREAM_MAXLEN),
      "*",
      "envelope",
      JSON.stringify(envelope),
    );
    if (messageId === null) {
      throw new Error(`xadd returned null for stream ${streamKey}`);
    }
    if (options.dedupeWindowMs) {
      await this.consumer.set(`${SEEN_PREFIX}${id}`, "1", "PX", options.dedupeWindowMs);
    }
    return { streamKey, id: messageId };
  }

  /** Publish to a Pub/Sub channel (high-frequency, non-durable round.tick). */
  async publishChannel(channel: string, message: Record<string, unknown>): Promise<void> {
    await this.pub.publish(channel, JSON.stringify(message));
  }

  /** Subscribe to a Pub/Sub channel. Returns an unsubscribe function. */
  async subscribeChannel(
    channel: string,
    handler: (message: Record<string, unknown>) => void
  ): Promise<() => Promise<void>> {
    await this.sub.subscribe(channel);
    // Keep a reference to this subscription's own listener. `removeAllListeners`
    // would also detach handlers for every other channel sharing this client,
    // silently turning off unrelated subscribers when one of them stops.
    const listener = (ch: string, raw: string): void => {
      if (ch !== channel) return;
      try {
        handler(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        handler({ raw });
      }
    };
    this.sub.on("message", listener);
    return async () => {
      await this.sub.unsubscribe(channel);
      this.sub.off("message", listener);
    };
  }

  /**
   * Subscribe to a set of events via a Redis consumer group. Returns a stop
   * function. On handler error the envelope is acked and pushed to dlq:<type>
   * (we never silently drop; the DLQ is the admin/ops recovery path).
   */
  async subscribe<TEvent extends InternalEventType>(
    handler: (envelope: EventEnvelope & { type: TEvent }) => Promise<void> | void,
    events: TEvent[],
    options: ConsumerOptions
  ): Promise<() => Promise<void>> {
    const {
      group, consumer, maxRetries = 5, blockMs = 5000, batchSize = 25,
      isProcessed, markProcessed, onError,
      pendingIdleMs = 60_000, reclaimIntervalMs = 30_000,
    } = options;
    let stopping = false;

    for (const type of events) {
      const streamKey = toStreamKey(type);
      try {
        await this.consumer.xgroup("CREATE", streamKey, group, "0", "MKSTREAM");
      } catch (err) {
        // BUSYGROUP expected when the group already exists
        if (err instanceof Error && !err.message.includes("BUSYGROUP")) throw err;
      }
    }

    /**
     * One entry, whether it arrived from `>` or was claimed from the pending
     * list. The ACK is always the LAST step, and only follows a successful
     * handler + markProcessed (or an already-processed idempotency check).
     */
    const processEntry = async (
      streamKey: string,
      type: TEvent,
      streamId: string,
      fields: Array<string>,
    ): Promise<void> => {
      const raw = fieldsToObject(fields).envelope;
      if (raw === undefined) {
        await this.consumer.xack(streamKey, group, streamId);
        return;
      }
      let envelope: EventEnvelope;
      try {
        envelope = JSON.parse(raw) as EventEnvelope;
      } catch {
        await this.consumer.xack(streamKey, group, streamId);
        return;
      }
      // Retry the handler up to `maxRetries` times before dead-lettering.
      // Previously every failure was DLQ'd on the first attempt, which
      // silently ignored the documented `maxRetries` option.
      let attempt = 0;
      for (;;) {
        try {
          if (isProcessed && (await isProcessed(envelope))) {
            await this.consumer.xack(streamKey, group, streamId);
            break;
          }
          await handler(envelope as EventEnvelope & { type: TEvent });
          if (markProcessed) await markProcessed(envelope);
          await this.consumer.xack(streamKey, group, streamId);
          break;
        } catch (err) {
          attempt += 1;
          onError?.(err);
          if (attempt > maxRetries) {
            await this.consumer.xadd(
              toDlqKey(type),
              "MAXLEN",
              "~",
              String(STREAM_MAXLEN),
              "*",
              "envelope",
              JSON.stringify({ ...envelope, error: String(err) }),
            );
            await this.consumer.xack(streamKey, group, streamId);
            break;
          }
        }
      }
    };

    const processEntries = async (
      type: TEvent,
      entries: Array<[string, Array<string>]>,
    ): Promise<void> => {
      const streamKey = toStreamKey(type);
      for (const [streamId, fields] of entries) await processEntry(streamKey, type, streamId, fields);
    };

    const consumeOne = async (type: TEvent): Promise<void> => {
      const streamKey = toStreamKey(type);
      const res = await this.consumer.xreadgroup(
        "GROUP", group, consumer,
        "COUNT", batchSize, "BLOCK", blockMs, "STREAMS", streamKey, ">"
      );
      if (!res) return;
      const entries = res as Array<[string, Array<[string, Array<string>]>]>;
      for (const [_stream, streamEntries] of entries) {
        await processEntries(type, streamEntries);
      }
    };

    /**
     * Recover entries that were delivered but never ACKed — the exact state a
     * process leaves behind when it dies after handling an event but before
     * XACK. Claiming is not acknowledging: the claimed entries go through the
     * same handler/markProcessed pipeline above, which ACKs only on success.
     */
    const reclaimPending = async (startup: boolean): Promise<void> => {
      for (const type of events) {
        const streamKey = toStreamKey(type);
        // Entries owned by THIS consumer name are safe to reclaim immediately
        // on startup (it is a fresh process with an old name). During steady
        // state require them to be stale too, so a live worker is not duplicated.
        const minIdle = startup ? 0 : pendingIdleMs;
        const pending = (await this.consumer.xpending(streamKey, group, "-", "+", batchSize)) as unknown as
          Array<[string, string, number, number]>;
        const mine = pending
          .filter((row) => String(row[1]) === consumer && Number(row[2]) >= minIdle)
          .map((row) => row[0]);
        if (mine.length > 0) {
          // ioredis's xclaim overloads end in a callback type; call the raw
          // command so a variadic id list type-checks.
          const claimed = await (this.consumer as unknown as {
            xclaim(...args: unknown[]): Promise<Array<[string, Array<string>]>>;
          }).xclaim(streamKey, group, consumer, minIdle, ...mine);
          await processEntries(type, claimed);
        }

        // Entries held by OTHER (dead) consumer names need a minimum idle time.
        const auto = (await this.consumer.xautoclaim(
          streamKey, group, consumer, pendingIdleMs, "0-0", "COUNT", batchSize,
        )) as [string, Array<[string, Array<string>]>, ...unknown[]];
        if (auto[1]?.length) await processEntries(type, auto[1]);
      }
    };

    // Startup reclaim is awaited: by the time subscribe() resolves, an event
    // left pending by a previous instance has been reprocessed and ACKed.
    try {
      await reclaimPending(true);
    } catch (err) {
      onError?.(err);
    }

    let lastReclaim = Date.now();
    const pump = async (): Promise<void> => {
      while (!stopping) {
        try {
          if (Date.now() - lastReclaim >= reclaimIntervalMs) {
            await reclaimPending(false);
            lastReclaim = Date.now();
          }
          for (const type of events) {
            await consumeOne(type);
          }
        } catch (err) {
          onError?.(err);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    };

    void pump();
    return async () => {
      stopping = true;
    };
  }

  async publishToDlq(type: string, envelope: EventEnvelope, cause: unknown): Promise<void> {
    await this.producer.xadd(
      toDlqKey(type),
      "MAXLEN",
      "~",
      String(STREAM_MAXLEN),
      "*",
      "envelope",
      JSON.stringify({ ...envelope, error: String(cause) }),
    );
  }

  /** Count entries in dlq:<type> (for admin restart/backfill decisions). */
  async dlqLength(type: string): Promise<number> {
    return this.consumer.xlen(toDlqKey(type));
  }

  /**
   * Read dead-lettered envelopes without mutating the DLQ. The `error` field is
   * diagnostic metadata added by the bus, not part of the original event.
   */
  async readDlq<T = unknown>(type: string, options: DlqReadOptions = {}): Promise<Array<DlqEntry<T>>> {
    const count = Math.min(Math.max(Math.trunc(options.count ?? 100), 1), 1000);
    const entries = await (this.consumer as unknown as {
      xrange(...args: unknown[]): Promise<Array<[string, Array<string>]>>;
    }).xrange(toDlqKey(type), options.start ?? "-", options.end ?? "+", "COUNT", String(count));

    return entries.flatMap(([streamId, fields]) => {
      const raw = fieldsToObject(fields).envelope;
      if (raw === undefined) return [];
      try {
        return [{ streamId, envelope: JSON.parse(raw) as EventEnvelope<T> & { error?: string } }];
      } catch {
        return [];
      }
    });
  }

  /**
   * Republish dead-lettered events to their original stream and remove the DLQ
   * entry only after XADD succeeds. The envelope `id` is preserved so consumers
   * that dedupe by event id still treat the retry as the same event.
   */
  async replayDlq(type: string, streamIds?: string[]): Promise<DlqReplayResult> {
    const key = toDlqKey(type);
    const raw = (this.consumer as unknown as {
      xrange(...args: unknown[]): Promise<Array<[string, Array<string>]>>;
    });
    const entries = streamIds?.length
      ? (await Promise.all(streamIds.map(async (id) => raw.xrange(key, id, id)))).flat()
      : await raw.xrange(key, "-", "+");

    const replayed: string[] = [];
    const skipped: string[] = [];
    for (const [streamId, fields] of entries) {
      const rawEnvelope = fieldsToObject(fields).envelope;
      if (rawEnvelope === undefined) {
        skipped.push(streamId);
        continue;
      }
      let envelope: EventEnvelope;
      try {
        envelope = JSON.parse(rawEnvelope) as EventEnvelope;
      } catch {
        // A malformed DLQ row can never be replayed; leave it for inspection.
        skipped.push(streamId);
        continue;
      }
      const { error: _error, ...original } = envelope as EventEnvelope & { error?: string };
      await this.producer.xadd(
        toStreamKey(type),
        "MAXLEN",
        "~",
        String(STREAM_MAXLEN),
        "*",
        "envelope",
        JSON.stringify(original),
      );
      await this.consumer.xdel(key, streamId);
      replayed.push(streamId);
    }
    return { replayed, skipped: [...new Set([...skipped, ...(streamIds ?? []).filter((id) => !replayed.includes(id) && !skipped.includes(id))])] };
  }
}