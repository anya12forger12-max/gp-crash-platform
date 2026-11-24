import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type CodenamesEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
import {
  getPool,
  closePool,
  createGame,
  getGame,
  setGameStatus,
  submitClue,
  getCluesForGame,
} from "./db.js";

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

const CreateGameSchema = z.object({
  session_id: z.string().uuid(),
});

const SubmitClueSchema = z.object({
  game_id: z.string().uuid(),
  word: z.string().min(1).max(32),
  number: z.coerce.number().int().min(1).max(100),
});

type RequestWithIdentity = FastifyRequest & { player?: AccessIdentity };

const playerOf = (req: FastifyRequest): AccessIdentity => (req as RequestWithIdentity).player!;

export async function buildCodenamesService(env: CodenamesEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors, { origin: env.CORS_ORIGIN.split(",") });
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

    try {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (!token) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
      }
      const identity = accessIdentity(await app.jwt.verify<Record<string, unknown>>(token));
      if (!identity) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid access token" });
      }
      (req as RequestWithIdentity).player = identity;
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

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await createGame(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      host_id: player.userId,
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

    const player = playerOf(req);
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
      spymaster_id: player.userId,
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

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    // Lifecycle transitions are the host's call: an authenticated player who
    // merely guessed a word must not be able to end or reopen the game.
    if (game.host_id !== player.userId) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "only the host may change game status" });
    }
    await setGameStatus(pool, id, body.data.status);
    return reply.send({ ok: true });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "codenames" }));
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
