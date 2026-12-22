import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type PictionaryEnv } from "./env.js";
import {
  getPool,
  closePool,
  createRound,
  getRound,
  endRound,
  submitGuess,
  getGuessesForRound,
  getRandomWord,
  type PictionaryRound,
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

const CreateRoundSchema = z.object({
  session_id: z.string().uuid(),
});

const SubmitGuessSchema = z.object({
  round_id: z.string().uuid(),
  guess: z.string().min(1).max(100),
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

/** The drawer is the verified token subject recorded at round creation. */
export function isRoundDrawer(round: PictionaryRound, userId: string): boolean {
  return round.drawer_id === userId;
}

/** The secret word belongs to the drawer and to admins, never to a guesser. */
export function pictionaryRoundView(
  round: PictionaryRound,
  userId: string,
  admin = false,
): Record<string, unknown> {
  const common = {
    id: round.id,
    session_id: round.session_id,
    drawer_id: round.drawer_id,
    status: round.status,
    started_at: round.started_at,
    ended_at: round.ended_at,
    winner_id: round.winner_id,
  };
  return isRoundDrawer(round, userId) || admin ? { ...common, word: round.word } : common;
}

/** A drawer already knows the word and must not be able to guess it, even as an admin. */
export function canSubmitPictionaryGuess(round: PictionaryRound, userId: string): boolean {
  return !isRoundDrawer(round, userId);
}

export async function buildPictionaryService(env: PictionaryEnv): Promise<FastifyInstance> {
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

  // ---------- create round ----------
  app.post("/v1/pictionary/rounds", async (req, reply) => {
    const parsed = CreateRoundSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const word = await getRandomWord(pool);
    const round = await createRound(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      word: word.word,
      // The drawer is taken from the verified session, never from the body.
      drawer_id: decoded.userId,
    });

    // The creator is the drawer, so the word is disclosed only to them. The
    // top-level field is kept for the existing client contract; only this
    // creation response ever carries it.
    return reply.code(201).send({
      round: pictionaryRoundView(round, decoded.userId, isAdminViewer(decoded.role)),
      word: round.word,
    });
  });

  // ---------- get round ----------
  app.get("/v1/pictionary/rounds/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const round = await getRound(pool, id);
    if (!round) {
      return reply.code(404).send({ error: "ROUND_NOT_FOUND", message: "round not found" });
    }
    const guesses = await getGuessesForRound(pool, id);
    return reply.send({
      round: pictionaryRoundView(round, decoded.userId, isAdminViewer(decoded.role)),
      guesses,
    });
  });

  // ---------- submit guess ----------
  app.post("/v1/pictionary/rounds/:id/guess", async (req, reply) => {
    const parsed = SubmitGuessSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id: roundId } = req.params as { id: string };
    if (roundId !== parsed.data.round_id) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "round_id does not match the URL" });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const round = await getRound(pool, roundId);
    if (!round) {
      return reply.code(404).send({ error: "ROUND_NOT_FOUND", message: "round not found" });
    }
    if (!canSubmitPictionaryGuess(round, decoded.userId)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "the drawer cannot guess" });
    }
    if (round.status !== "drawing") {
      return reply.code(409).send({ error: "ROUND_NOT_DRAWING", message: "round is not in drawing state" });
    }

    const correct = parsed.data.guess.toLowerCase() === round.word.toLowerCase();
    const guess = await submitGuess(pool, {
      id: randomUUID(),
      round_id: roundId,
      user_id: decoded.userId,
      username: decoded.username,
      guess: parsed.data.guess,
      correct,
    });

    if (correct) {
      await endRound(pool, roundId, decoded.userId);
    }

    // Never echo the secret word back to a guesser, not even on a correct guess.
    return reply.send({ guess, correct });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "pictionary" }));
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
