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

/**
 * Structural check applied to every envelope read back off a stream.
 *
 * `JSON.parse` only proves the payload was valid JSON; a truncated write, an
 * operator pasting into Redis, or a bug in a publisher can put an object with
 * no `payload` or a string `payload` on a stream that real services consume.
 * Handlers assume the documented shape and index into `event.payload`, so
 * delivering an unvalidated envelope turns corrupt data into an exception in
 * the middle of a settlement path. Fail closed by dead-lettering it instead.
 */
export function isEventEnvelope(value: unknown): value is EventEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" && v.id.length > 0 &&
    typeof v.type === "string" && v.type.length > 0 &&
    typeof v.publishedAt === "string" && !Number.isNaN(Date.parse(v.publishedAt)) &&
    typeof v.payload === "object" && v.payload !== null && !Array.isArray(v.payload)
  );
}

export interface PublishResult {
  streamKey: string;
  id: string;
}

export interface PublishChannelResult {
  channel: string;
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
    this.sub.on("message", (ch, raw) => {
      if (ch !== channel) return;
      try {
        const message: unknown = JSON.parse(raw);
        // Channel messages are not envelopes, but they are still expected to be
        // JSON objects. Forwarding `null`, an array or a scalar makes handlers
        // such as round.tick broadcast garbage to every connected player.
        if (typeof message === "object" && message !== null && !Array.isArray(message)) {
          handler(message as Record<string, unknown>);
        }
      } catch {
        // A truncated frame is not a message. Dropping it is safer than
        // inventing a `{ raw }` payload that looks like a valid one.
      }
    });
    return async () => {
      await this.sub.unsubscribe(channel);
      this.sub.removeAllListeners("message");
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
    const { group, consumer, maxRetries = 5, blockMs = 5000, batchSize = 25, isProcessed, markProcessed, onError } = options;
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

    const consumeOne = async (type: TEvent): Promise<void> => {
      const streamKey = toStreamKey(type);
      const res = await this.consumer.xreadgroup(
        "GROUP", group, consumer,
        "COUNT", batchSize, "BLOCK", blockMs, "STREAMS", streamKey, ">"
      );
      if (!res) return;
      const entries = res as Array<[string, Array<[string, Array<string>]>]>;
      for (const [_stream, streamEntries] of entries) {
        for (const [streamId, fields] of streamEntries) {
          const raw = fieldsToObject(fields).envelope;
          if (raw === undefined) {
            await this.consumer.xack(streamKey, group, streamId);
            continue;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            await this.publishToDlq(type, { raw, streamId }, "invalid JSON envelope");
            await this.consumer.xack(streamKey, group, streamId);
            continue;
          }
          if (!isEventEnvelope(parsed)) {
            // The stream entry belongs to `type` even when its payload is
            // corrupt, so it can still be quarantined under a recoverable key.
            onError?.(new Error(`invalid event envelope on ${streamKey}:${streamId}`));
            await this.publishToDlq(type, { raw, streamId }, "invalid event envelope");
            await this.consumer.xack(streamKey, group, streamId);
            continue;
          }
          const envelope = parsed;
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
                await this.publishToDlq(type, envelope, err);
                await this.consumer.xack(streamKey, group, streamId);
                break;
              }
            }
          }
        }
      }
    };

    const pump = async (): Promise<void> => {
      while (!stopping) {
        try {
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

  async publishToDlq(type: string, envelope: object, cause: unknown): Promise<void> {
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
}