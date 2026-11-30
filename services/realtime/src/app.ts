import { registerErrorHandler, checkResponsibleGaming } from "@gp/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { EventBus } from "@gp/event-bus";
import Redis from "ioredis";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "./env.js";
import { allowedOrigin, parseOrigins } from "./cors.js";
import { HttpGameClient } from "./game-client.js";
import { createRealtimeMetrics, type RealtimeMetrics } from "./metrics.js";
import { buildRealtime, attachRedisAdapter, type RealtimeHandle } from "./realtime.js";
import type { SessionStore } from "./auth.js";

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
  /**
   * Injectable responsible-gaming control, forwarded to the socket layer.
   *
   * The bet path fails closed, so this seam is not optional in practice for anything that
   * places a bet: without a control -- real or stubbed -- every bet is refused.
   */
  checkResponsibleGaming?: typeof checkResponsibleGaming;
  /** Session-liveness store; production uses a dedicated Redis connection. */
  sessionStore?: SessionStore;
  /** Shared with the socket layer so /metrics reports the same registry. */
  metrics?: RealtimeMetrics;
}

export async function buildRealtimeService(opts: BuildRealtimeServiceOptions): Promise<{
  app: ReturnType<typeof Fastify>;
  realtime: RealtimeHandle;
  close: () => Promise<void>;
}> {
  const env = opts.env;
  const metrics = opts.metrics ?? createRealtimeMetrics();
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  registerErrorHandler(app as any);
  const corsOrigins = parseOrigins(env.CORS_ORIGIN, env.NODE_ENV === "production");
  await app.register(cors as any, {
    origin: (origin: string | undefined, callback: (err: Error | null, allow: string | boolean) => void) =>
      callback(null, allowedOrigin(origin, corsOrigins) ?? false),
    credentials: true,
  });

  const eventBus = opts.eventBus ?? new EventBus(env.REDIS_URL);
  const sessionRedis = opts.sessionStore
    ? null
    : new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  const sessionStore = opts.sessionStore ?? (sessionRedis as NonNullable<typeof opts.sessionStore>);
  // A transient Redis failure is reported by the fail-closed liveness check, not
  // by an unhandled 'error' event that takes the process down.
  sessionRedis?.on("error", () => undefined);
  const game = opts.game ?? new HttpGameClient(env);

  // Socket.io is attached to Fastify's own HTTP server.
  //
  // Without this, `new Server({ cors })` creates an io instance bound to no
  // listening socket: the service answers /health over HTTP and passes every
  // test, because the tests inject their own server via `createServer`, while
  // production serves no websockets at all. `app.server` is created by Fastify
  // before listen() and is the same socket clients connect to, so mounting here
  // makes the one in the tests and the one in production identical.
  const realtime = buildRealtime({
    env,
    eventBus,
    game,
    httpServer: app.server,
    // forwarded: without this the injected control is silently dropped and the caller
    // believes it configured enforcement it never reached
    checkResponsibleGaming: opts.checkResponsibleGaming,
    sessionStore,
    metrics,
  });

  let adapter: { pub: ReturnType<typeof attachRedisAdapter>["pub"]; sub: ReturnType<typeof attachRedisAdapter>["sub"] } | null =
    null;
  if (opts.useRedisAdapter !== false) {
    // attached after the sockets exist, before listen
    adapter = attachRedisAdapter(realtime.io, env);
  }

  app.get("/health", async () => ({ status: "ok", service: "realtime" }));

  app.get("/metrics", async (_req, reply) => {
    return reply.type("text/plain; version=0.0.4; charset=utf-8").send(metrics.registry.render());
  });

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

  // A REST view of the feed, for operators and a no-socket fallback.
  //
  // This was previously unauthenticated -- it shipped with no check at all while
  // every other service guards its internal routes -- which let anyone who could
  // reach the service read internal state. Now gated on the service token, and
  // read-only by construction: the feed is a UI convenience, not a ledger.
  app.get("/internal/feed", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return reply
        .code(401)
        .send({ error: { code: ERROR_CODES.UNAUTHORIZED, message: "invalid service token" } });
    }
    return reply.code(200).send({ data: { items: realtime.feed.all() } });
  });

  /**
   * Aviator REST compatibility, reached only through the gateway's public
   * `/api/*` routes. The gateway injects the service token and verifies the
   * client's legacy view token before forwarding the authenticated userId, so
   * this is a read-only view of one player's bounded in-memory history -- never
   * a wallet or bet mutation, and never another player's settled bets.
   *
   * `name` is still accepted as a fallback for older callers, but the gateway
   * no longer sends it: a display name alone was enough to read anyone's history.
   */
  app.post("/internal/aviator/my-info", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return reply
        .code(401)
        .send({ error: { code: ERROR_CODES.UNAUTHORIZED, message: "invalid service token" } });
    }
    const body = (req.body as { userId?: unknown; name?: unknown } | undefined) ?? {};
    if (body.userId !== undefined) return reply.code(200).send(realtime.aviator.myInfo(body.userId));
    return reply.code(200).send(realtime.aviator.myInfoByName(body.name));
  });

  app.get("/internal/aviator/history/:period", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return reply
        .code(401)
        .send({ error: { code: ERROR_CODES.UNAUTHORIZED, message: "invalid service token" } });
    }
    const period = (req.params as { period: string }).period;
    if (period !== "day" && period !== "month" && period !== "year") {
      return reply
        .code(400)
        .send({ error: { code: ERROR_CODES.VALIDATION_ERROR, message: "invalid history period" } });
    }
    return reply.code(200).send(realtime.aviator.topHistory(period));
  });

  const close = async () => {
    await realtime.shutdown();
    if (adapter) {
      await Promise.allSettled([adapter.pub.quit(), adapter.sub.quit()]);
    }
    await eventBus.close().catch(() => undefined);
    if (sessionRedis) await sessionRedis.quit().catch(() => undefined);
    await app.close().catch(() => undefined);
  };

  return { app, realtime, close };
}

export function parseRealtimeEnv(raw: Record<string, unknown>): RealtimeEnv {
  return realtimeEnvSchema.parse(raw);
}

export { ERROR_CODES };
