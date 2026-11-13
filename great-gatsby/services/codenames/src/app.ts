import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type CodenamesEnv } from "./env.js";
import {
  getPool,
  closePool,
  createGame,
  getGame,
  setGameStatus,
  submitClue,
  getCluesForGame,
} from "./db.js";

const CreateGameSchema = z.object({
  session_id: z.string().uuid(),
});

const SubmitClueSchema = z.object({
  game_id: z.string().uuid(),
  word: z.string().min(1).max(32),
  number: z.coerce.number().int().min(1).max(100),
});

type JWTPayload = {
  userId: string;
  username: string;
};

export async function buildCodenamesService(env: CodenamesEnv): Promise<FastifyInstance> {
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
  app.post("/v1/codenames/games", async (req, reply) => {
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
      host_id: decoded.userId,
    });

    return reply.code(201).send({ game });
  });

  // ---------- get game ----------
  app.get("/v1/codenames/games/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    const clues = await getCluesForGame(pool, id);
    return reply.send({ game, clues });
  });

  // ---------- submit clue ----------
  app.post("/v1/codenames/games/:id/clue", async (req, reply) => {
    const parsed = SubmitClueSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id: gameId } = req.params as { id: string };

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, gameId);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (game.status !== "active") {
      return reply.code(409).send({ error: "GAME_NOT_ACTIVE", message: "game is not active" });
    }

    const clue = await submitClue(pool, {
      id: randomUUID(),
      game_id: gameId,
      spymaster_id: decoded.userId,
      word: parsed.data.word,
      number: parsed.data.number,
    });

    return reply.send({ clue });
  });

  // ---------- set game status ----------
  app.post("/v1/codenames/games/:id/status", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ status: z.enum(["setup", "active", "ended"]) }).safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: body.error.flatten() });
    }

    const pool = getPool(env.DATABASE_URL);
    await setGameStatus(pool, id, body.data.status);
    return reply.send({ ok: true });
  });

  app.addHook("onClose", async () => {
    await closePool();
  });

  return app;
}
