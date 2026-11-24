import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GinRummyEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
import {
  getPool,
  closePool,
  createGame,
  getGame,
  joinGame,
  setGameStatus,
  type GinRummyGame,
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

const JoinGameSchema = z.object({
  game_id: z.string().uuid(),
});

type RequestWithIdentity = FastifyRequest & { player?: AccessIdentity };

const playerOf = (req: FastifyRequest): AccessIdentity => (req as RequestWithIdentity).player!;

/**
 * A hand is concealed from everyone but its owner. The raw row carries both
 * hands so the end handler can validate the winner; no response may carry it.
 */
function visibleGame(game: GinRummyGame, viewerId: string): GinRummyGame {
  return {
    ...game,
    player1_hand: game.player1_id === viewerId ? game.player1_hand : [],
    player2_hand: game.player2_id === viewerId ? game.player2_hand : [],
  };
}

export async function buildGinRummyService(env: GinRummyEnv): Promise<FastifyInstance> {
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
  app.post("/v1/gin-rummy/games", async (req, reply) => {
    const parsed = CreateGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await createGame(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      player1_id: player.userId,
    });

    return reply.code(201).send({ game: visibleGame(game, player.userId) });
  });

  // ---------- get game ----------
  app.get("/v1/gin-rummy/games/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    return reply.send({ game: visibleGame(game, player.userId) });
  });

  // ---------- join game ----------
  app.post("/v1/gin-rummy/games/:id/join", async (req, reply) => {
    const parsed = JoinGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, parsed.data.game_id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (game.status !== "waiting") {
      return reply.code(409).send({ error: "GAME_NOT_WAITING", message: "game is not waiting for players" });
    }

    const updated = await joinGame(pool, parsed.data.game_id, player.userId);
    return reply.send({ game: visibleGame(updated, player.userId) });
  });

  // ---------- end game ----------
  app.post("/v1/gin-rummy/games/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ winner_id: z.string().uuid().optional() }).safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: body.error.flatten() });
    }

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    // A caller can only end a game they are actually seated in.
    if (game.player1_id !== player.userId && game.player2_id !== player.userId) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a participant in this game" });
    }
    // The winner is part of the game result, so it must name a participant:
    // accepting any uuid would let a player award themselves a foreign win.
    const winner = body.data.winner_id;
    if (winner && winner !== game.player1_id && winner !== game.player2_id) {
      return reply.code(422).send({ error: "INVALID_WINNER", message: "winner is not a participant" });
    }
    await setGameStatus(pool, id, "ended", winner ?? null);
    return reply.send({ ok: true });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "gin-rummy" }));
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
