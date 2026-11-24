import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type ChatEnv } from "./env.js";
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
  // The body may repeat the room for older clients, but the URL is the only
  // authoritative value. A mismatch is rejected instead of silently retargeting
  // a message into another room.
  room: z.string().min(1).max(64).optional(),
  content: z.string().min(1).max(4000),
});

const CreateRoomSchema = z.object({
  name: z.string().min(1).max(64),
});

type JWTPayload = {
  userId: string;
  username: string;
};

/**
 * Returns the URL room when the body omits it or agrees with it, and `null`
 * when a client tries to post into a different room than the one it addressed.
 */
export function resolveMessageRoom(urlRoom: string, bodyRoom: string | undefined): string | null {
  if (bodyRoom === undefined) return urlRoom;
  return bodyRoom === urlRoom ? urlRoom : null;
}

export const MAX_MESSAGE_LIMIT = 100;
const DEFAULT_MESSAGE_LIMIT = 50;

/**
 * A negative or non-numeric limit is invalid, not a request for "everything".
 * Valid values are clamped to the platform's page size (00_shared_contracts.md).
 */
export function parseMessageLimit(raw: unknown): { ok: true; limit: number } | { ok: false } {
  if (raw === undefined) return { ok: true, limit: DEFAULT_MESSAGE_LIMIT };
  const parsed = z.coerce.number().int().min(1).safeParse(raw);
  if (!parsed.success) return { ok: false };
  return { ok: true, limit: Math.min(parsed.data, MAX_MESSAGE_LIMIT) };
}

export async function buildChatService(env: ChatEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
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
    await app.jwt.verify<JWTPayload>(token);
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
    const parsedLimit = parseMessageLimit((req.query as { limit?: string }).limit);
    if (!parsedLimit.ok) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "invalid limit" });
    }
    const pool = getPool(env.DATABASE_URL);
    const messages = await listMessages(pool, room, parsedLimit.limit);
    return reply.send({ messages });
  });

  // ---------- send message ----------
  app.post("/v1/chat/rooms/:room/messages", async (req, reply) => {
    const parsed = SendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { content } = parsed.data;
    const room = resolveMessageRoom((req.params as { room: string }).room, parsed.data.room);
    if (room === null) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "room does not match the URL" });
    }

    // Get user from JWT (already verified by onRequest hook)
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const message = await createMessage(pool, {
      id: randomUUID(),
      room,
      user_id: decoded.userId,
      username: decoded.username,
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
