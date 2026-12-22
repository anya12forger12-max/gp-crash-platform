import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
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

type JWTPayload = {
  userId: string;
  username: string;
  role?: string;
};

const ADMIN_ROLES = new Set(["superadmin", "finance", "risk", "support", "admin"]);

export function isAdminViewer(role: string | undefined): boolean {
  return typeof role === "string" && ADMIN_ROLES.has(role);
}

/**
 * A player sees their own hand, the public discard pile and only the *count*
 * of the face-down stock / opponent's hand. Neither hidden array is ever
 * serialised into a response.
 */
export function ginRummyGameView(
  game: GinRummyGame,
  userId: string,
  admin = false,
): Record<string, unknown> | null {
  const asPlayer1 = game.player1_id === userId;
  const asPlayer2 = game.player2_id === userId;
  if (!asPlayer1 && !asPlayer2 && !admin) return null;

  const common = {
    id: game.id,
    session_id: game.session_id,
    player1_id: game.player1_id,
    player2_id: game.player2_id,
    discard_pile: game.discard_pile,
    stock_pile_count: game.stock_pile.length,
    status: game.status,
    current_turn: game.current_turn,
    winner_id: game.winner_id,
    created_at: game.created_at,
    ended_at: game.ended_at,
  };
  if (!asPlayer1 && !asPlayer2) return common;
  return {
    ...common,
    hand: asPlayer1 ? game.player1_hand : game.player2_hand,
    opponent_hand_count: asPlayer1 ? game.player2_hand.length : game.player1_hand.length,
  };
}

/**
 * The fork has no move history or hand evaluator, so the only authoritative
 * outcome signal is the server-maintained `current_turn`. A client-supplied
 * winner_id is never part of this calculation. An already-ended game keeps the
 * winner recorded by the server (ending twice is idempotent).
 */
export function determineGinRummyWinner(game: GinRummyGame): string | null {
  if (game.status === "ended") return game.winner_id;
  if (!game.player2_id) return null;
  return game.current_turn === game.player1_id || game.current_turn === game.player2_id
    ? game.current_turn
    : null;
}

export function canEndGinRummyGame(game: GinRummyGame, userId: string, admin: boolean): boolean {
  return admin || game.player1_id === userId || game.player2_id === userId;
}

export async function buildGinRummyService(env: GinRummyEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors, { origin: env.CORS_ORIGIN?.split(",") ?? ["http://localhost:5173"] });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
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
      await app.jwt.verify<JWTPayload>(token);
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid or expired token" });
    }
  });

  const verifiedUser = async (req: FastifyRequest): Promise<JWTPayload> => {
    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) throw new Error("missing bearer token");
    return app.jwt.verify<JWTPayload>(token);
  };

  // ---------- create game ----------
  app.post("/v1/gin-rummy/games", async (req, reply) => {
    const parsed = CreateGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await createGame(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      player1_id: decoded.userId,
    });

    return reply.code(201).send({ game: ginRummyGameView(game, decoded.userId) });
  });

  // ---------- get game ----------
  app.get("/v1/gin-rummy/games/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);

    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    const view = ginRummyGameView(game, decoded.userId, admin);
    if (!view) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a player in this game" });
    }
    return reply.send({ game: view });
  });

  // ---------- join game ----------
  app.post("/v1/gin-rummy/games/:id/join", async (req, reply) => {
    const parsed = JoinGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    if (id !== parsed.data.game_id) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "game_id does not match the URL" });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (game.status !== "waiting") {
      return reply.code(409).send({ error: "GAME_NOT_WAITING", message: "game is not waiting for players" });
    }

    const updated = await joinGame(pool, id, decoded.userId);
    return reply.send({ game: ginRummyGameView(updated, decoded.userId) });
  });

  // ---------- end game ----------
  app.post("/v1/gin-rummy/games/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);

    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (!canEndGinRummyGame(game, decoded.userId, admin)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a player in this game" });
    }

    // No winner_id is read from the body. The server derives it from the game
    // state it owns, and only that value is persisted and returned.
    const winnerId = determineGinRummyWinner(game);
    await setGameStatus(pool, id, "ended", winnerId);
    return reply.send({ ok: true, winner_id: winnerId });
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
