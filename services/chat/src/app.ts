import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type ChatEnv } from "./env.js";
import { getPool, closePool, createMessage, listMessages, createRoom, listRooms } from "./db.js";

const SendMessageSchema = z.object({
  room: z.string().min(1).max(64),
  content: z.string().min(1).max(4000),
});

const CreateRoomSchema = z.object({
  name: z.string().min(1).max(64),
});

type JWTPayload = {
  userId: string;
  username: string;
};

export async function buildChatService(env: ChatEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
  });

  // Auth middleware
  app.addHook("onRequest", async (req, reply) => {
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

  app.addHook("onClose", async () => {
    await closePool();
  });

  return app;
}
