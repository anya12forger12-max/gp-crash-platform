import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GinRummyEnv } from "./env.js";
import {
  getPool,
  closePool,
  createGame,
  getGame,
  joinGame,
  setGameStatus,
} from "./db.js";

const CreateGameSchema = z.object({
  session_id: z.string().uuid(),
});

const JoinGameSchema = z.object({
  game_id: z.string().uuid(),
});

type JWTPayload = {
  userId: string;
  username: string;
};

export async function buildGinRummyService(env: GinRummyEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors, { origin: env.CORS_ORIGIN?.split(",") ?? ["http://localhost:5173"] });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
  });

  // Auth middleware
  app.addHook("onRequest", async (req, reply) => {
    try {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (!token) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
      }
      await app.jwt.verify<JWTPayload>(token);
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid or expired token" });
    }
  });

  // ---------- create game ----------
  app.post("/v1/gin-rummy/games", async (req, reply) => {
    const parsed = CreateGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const game = await createGame(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      player1_id: decoded.userId,
    });

    return reply.code(201).send({ game });
  });

  // ---------- get game ----------
  app.get("/v1/gin-rummy/games/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    return reply.send({ game });
  });

  // ---------- join game ----------
  app.post("/v1/gin-rummy/games/:id/join", async (req, reply) => {
    const parsed = JoinGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, parsed.data.game_id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (game.status !== "waiting") {
      return reply.code(409).send({ error: "GAME_NOT_WAITING", message: "game is not waiting for players" });
    }

    const updated = await joinGame(pool, parsed.data.game_id, decoded.userId);
    return reply.send({ game: updated });
  });

  // ---------- end game ----------
  app.post("/v1/gin-rummy/games/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ winner_id: z.string().uuid().optional() }).safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: body.error.flatten() });
    }

    const pool = getPool(env.DATABASE_URL);
    await setGameStatus(pool, id, "ended", body.data.winner_id ?? null);
    return reply.send({ ok: true });
  });

  app.addHook("onClose", async () => {
    await closePool();
  });

  return app;
}
