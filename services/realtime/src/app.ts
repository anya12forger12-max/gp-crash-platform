import Fastify from "fastify";
import cors from "@fastify/cors";
import { EventBus } from "@gp/event-bus";
import { ERROR_CODES } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "./env.js";
import { HttpGameClient } from "./game-client.js";
import { buildRealtime, attachRedisAdapter, type RealtimeHandle } from "./realtime.js";

/**
 * Realtime service HTTP surface.
 *
 * The sockets are mounted on this server's underlying http server, so one port
 * carries /health, /ready and /socket.io. There is deliberately no public REST
 * bet endpoint here: all bet mutation goes over the socket so there is exactly
 * one path, with one auth check and one idempotency requirement.
 */

export interface BuildRealtimeServiceOptions {
  env: RealtimeEnv;
  eventBus?: EventBus;
  game?: HttpGameClient;
  /** skip the redis adapter (single-instance dev / tests) */
  useRedisAdapter?: boolean;
}

export async function buildRealtimeService(opts: BuildRealtimeServiceOptions): Promise<{
  app: ReturnType<typeof Fastify>;
  realtime: RealtimeHandle;
  close: () => Promise<void>;
}> {
  const env = opts.env;
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  await app.register(cors, { origin: env.CORS_ORIGIN, credentials: true });

  const eventBus = opts.eventBus ?? new EventBus(env.REDIS_URL);
  const game = opts.game ?? new HttpGameClient(env);

  const realtime = buildRealtime({ env, eventBus, game });

  let adapter: { pub: ReturnType<typeof attachRedisAdapter>["pub"]; sub: ReturnType<typeof attachRedisAdapter>["sub"] } | null =
    null;
  if (opts.useRedisAdapter !== false) {
    // attached after the sockets exist, before listen
    adapter = attachRedisAdapter(realtime.io, env);
  }

  app.get("/health", async () => ({ status: "ok", service: "realtime" }));

  app.get("/ready", async (_req, reply) => {
    // ready means: we can accept a socket *and* the event bus is wired. A service
    // that is listening but blind to round events would look healthy and silently
    // never push a tick, so the fan-out is part of readiness.
    try {
      const busUp = await eventBus.ping();
      if (!busUp) {
        return reply.code(503).send({
          status: "not_ready",
          reason: "event bus unreachable",
        });
      }
      return reply.code(200).send({
        status: "ready",
        sockets: realtime.connectionCount(),
        feedSize: realtime.feed.size,
      });
    } catch (err) {
      return reply.code(503).send({ status: "not_ready", reason: (err as Error).message });
    }
  });

  // a small REST view of the feed, for operators and for a no-socket fallback
  app.get("/internal/feed", async (_req, reply) =>
    reply.code(200).send({ data: { items: realtime.feed.all() } }),
  );

  const close = async () => {
    await realtime.shutdown();
    if (adapter) {
      await Promise.allSettled([adapter.pub.quit(), adapter.sub.quit()]);
    }
    await eventBus.close().catch(() => undefined);
    await app.close().catch(() => undefined);
  };

  return { app, realtime, close };
}

export function parseRealtimeEnv(raw: Record<string, unknown>): RealtimeEnv {
  return realtimeEnvSchema.parse(raw);
}

export { ERROR_CODES };
