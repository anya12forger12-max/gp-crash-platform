import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type ChatEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
import { getPool, closePool, createMessage, listMessages, createRoom, listRooms } from "./db.js";

/**
 * The request's route path.
 *
 * Fastify 4 exposes it as `req.routerPath`; Fastify 5 removed that and
 * answers `req.routeOptions.url`. The service is on one of them depending on
 * which copy it was built from, and a probe that silently stopped matching is
 * how a container ends up "unhealthy" while serving perfectly.
 */
function requestPath(req: { routerPath?: string; routeOptions?: { url?: string }; url?: string }): string {
  return String(req.routeOptions?.url ?? req.routerPath ?? req.url ?? "");
}

const SendMessageSchema = z.object({
  room: z.string().min(1).max(64),
  content: z.string().min(1).max(4000),
});

const CreateRoomSchema = z.object({
  name: z.string().min(1).max(64),
});

type RequestWithIdentity = FastifyRequest & { player?: AccessIdentity };

const playerOf = (req: FastifyRequest): AccessIdentity => (req as RequestWithIdentity).player!;

export async function buildChatService(env: ChatEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
    verify: ACCESS_TOKEN_VERIFY_OPTIONS,
  });

  // Auth middleware
  app.addHook("onRequest", async (req, reply) => {
    // the probes are not player calls: a container that cannot be probed
    // cannot be reported ready
    if (requestPath(req) === "/health" || requestPath(req) === "/ready") return;

    // Fastify 5 removed `req.routerPath`, so the path check that used to
    // exempt the public listing silently stopped matching -- and every route,
    // the public one included, demanded a token. `req.routeOptions.url` is
    // its replacement. The exemption is for the listing only: creating a room
    // needs a player, which the path-only check never meant to allow.
    if (req.method === "GET" && req.routeOptions.url === "/v1/chat/rooms") return;
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    if (!token) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    try {
      // fast-jwt's verify<T> requires an object/string payload type; `unknown`
      // does not satisfy that constraint even though accessIdentity narrows it.
      const identity = accessIdentity(await app.jwt.verify<Record<string, unknown>>(token));
      if (!identity) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid access token" });
      }
      (req as RequestWithIdentity).player = identity;
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid or expired token" });
    }
  });

  // ---------- list rooms ----------
  app.get("/v1/chat/rooms", async (_req, reply) => {
    const pool = getPool(env.DATABASE_URL);
    const rooms = await listRooms(pool);
    return reply.send({ rooms });
  });

  // ---------- create room ----------
  app.post("/v1/chat/rooms", async (req, reply) => {
    const parsed = CreateRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const pool = getPool(env.DATABASE_URL);
    const id = randomUUID();
    const room = await createRoom(pool, id, parsed.data.name);
    return reply.code(201).send({ room });
  });

  // ---------- list messages ----------
  app.get("/v1/chat/rooms/:room/messages", async (req, reply) => {
    const { room } = req.params as { room: string };
    const limit = (req.query as { limit?: string }).limit ? Number((req.query as { limit?: string }).limit) : 50;
    const pool = getPool(env.DATABASE_URL);
    const messages = await listMessages(pool, room, limit);
    return reply.send({ messages });
  });

  // ---------- send message ----------
  app.post("/v1/chat/rooms/:room/messages", async (req, reply) => {
    const parsed = SendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { room, content } = parsed.data;

    // Identity comes from the verified `sub` claim, never from the body.
    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const message = await createMessage(pool, {
      id: randomUUID(),
      room,
      user_id: player.userId,
      username: player.username,
      content,
    });

    return reply.code(201).send({ message });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "chat" }));
  app.get("/ready", async (_req, reply) => {
    try {
      const pool = getPool(env.DATABASE_URL);
      await pool.query("SELECT 1");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
  });

  app.addHook("onClose", async () => {
    await closePool();
  });

  return app;
}
