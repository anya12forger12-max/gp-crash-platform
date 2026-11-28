import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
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
  getGamePlayer,
  addGamePlayer,
  type CodenamesGame,
  type CodenamesRole,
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

const SubmitClueSchema = z.object({
  game_id: z.string().uuid(),
  word: z.string().min(1).max(32),
  number: z.coerce.number().int().min(1).max(100),
});

const StatusSchema = z.object({
  status: z.enum(["setup", "active", "ended"]),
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
 * The only fields a guesser is allowed to see: the board without its team
 * assignments and, crucially, without the assassin word. Sorting is deliberate
 * -- preserving the stored order would group the words by team.
 *
 * Spymasters (the host is seated as one) and admins see the full layout.
 */
export function redactCodenamesGame(
  game: CodenamesGame,
  role: CodenamesRole | null,
  admin: boolean,
): Record<string, unknown> {
  const common = {
    id: game.id,
    session_id: game.session_id,
    host_id: game.host_id,
    status: game.status,
    current_team: game.current_team,
    created_at: game.created_at,
    ended_at: game.ended_at,
  };
  if (admin || role === "spymaster") {
    return {
      ...common,
      red_team_words: game.red_team_words,
      blue_team_words: game.blue_team_words,
      neutral_words: game.neutral_words,
      assassin_word: game.assassin_word,
    };
  }
  return {
    ...common,
    board: [...game.red_team_words, ...game.blue_team_words, ...game.neutral_words].sort(),
  };
}

/** A state read is a player call: strangers must not learn even the board. */
export function canReadCodenamesGame(role: CodenamesRole | null, admin: boolean): boolean {
  return admin || role !== null;
}

/** Only the owner (or an admin) may change the lifecycle of a game. */
export function canSetCodenamesStatus(game: CodenamesGame, userId: string, admin: boolean): boolean {
  return admin || game.host_id === userId;
}

/** Clues are spymaster work; a guesser must not be able to hand out clues. */
export function canSubmitCodenamesClue(
  game: CodenamesGame,
  role: CodenamesRole | null,
  admin: boolean,
  userId: string,
): boolean {
  return admin || role === "spymaster" || game.host_id === userId;
}

export async function buildCodenamesService(env: CodenamesEnv): Promise<FastifyInstance> {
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
  app.post("/v1/codenames/games", async (req, reply) => {
    const parsed = CreateGameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await createGame(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      host_id: decoded.userId,
    });

    // The creator is the spymaster: only that server-seated role gets the word
    // layout back at creation time.
    return reply.code(201).send({ game: redactCodenamesGame(game, "spymaster", isAdminViewer(decoded.role)) });
  });

  // ---------- join game ----------
  app.post("/v1/codenames/games/:id/join", async (req, reply) => {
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
    if (game.status === "ended") {
      return reply.code(409).send({ error: "GAME_NOT_ACTIVE", message: "game has ended" });
    }

    // Anyone who joins is a guesser by definition; the body has no say in it.
    const player = await addGamePlayer(pool, { game_id: id, user_id: decoded.userId, role: "guesser" });
    return reply.send({ player });
  });

  // ---------- get game ----------
  app.get("/v1/codenames/games/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);

    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    const player = await getGamePlayer(pool, id, decoded.userId);
    if (!canReadCodenamesGame(player?.role ?? null, admin)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a player in this game" });
    }
    const clues = await getCluesForGame(pool, id);
    return reply.send({ game: redactCodenamesGame(game, player?.role ?? null, admin), clues });
  });

  // ---------- submit clue ----------
  app.post("/v1/codenames/games/:id/clue", async (req, reply) => {
    const parsed = SubmitClueSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id: gameId } = req.params as { id: string };
    if (gameId !== parsed.data.game_id) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "game_id does not match the URL" });
    }

    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, gameId);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    const player = await getGamePlayer(pool, gameId, decoded.userId);
    if (!canSubmitCodenamesClue(game, player?.role ?? null, admin, decoded.userId)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "only the spymaster may post a clue" });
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
    const body = StatusSchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: body.error.flatten() });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const game = await getGame(pool, id);
    if (!game) {
      return reply.code(404).send({ error: "GAME_NOT_FOUND", message: "game not found" });
    }
    if (!canSetCodenamesStatus(game, decoded.userId, isAdminViewer(decoded.role))) {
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
