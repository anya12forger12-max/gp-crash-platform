import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type PictionaryEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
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

type RequestWithIdentity = FastifyRequest & { player?: AccessIdentity };

const playerOf = (req: FastifyRequest): AccessIdentity => (req as RequestWithIdentity).player!;

/**
 * The word is a drawing secret: only the drawer may see it while the round is
 * live. Once the round ends it is public, so both guesses and reveal frames can
 * show it without leaking a still-active answer.
 */
function visibleRound(round: PictionaryRound, viewerId: string): PictionaryRound | Omit<PictionaryRound, "word"> {
  if (round.status === "ended" || round.drawer_id === viewerId) return round;
  const { word: _word, ...rest } = round;
  return rest;
}

export async function buildPictionaryService(env: PictionaryEnv): Promise<FastifyInstance> {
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

  // ---------- create round ----------
  app.post("/v1/pictionary/rounds", async (req, reply) => {
    const parsed = CreateRoundSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const word = await getRandomWord(pool);
    const round = await createRound(pool, {
      id: randomUUID(),
      session_id: parsed.data.session_id,
      word: word.word,
      drawer_id: player.userId,
    });

    return reply.code(201).send({ round, word: word.word });
  });

  // ---------- get round ----------
  app.get("/v1/pictionary/rounds/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const round = await getRound(pool, id);
    if (!round) {
      return reply.code(404).send({ error: "ROUND_NOT_FOUND", message: "round not found" });
    }
    const guesses = await getGuessesForRound(pool, id);
    return reply.send({ round: visibleRound(round, player.userId), guesses });
  });

  // ---------- submit guess ----------
  app.post("/v1/pictionary/rounds/:id/guess", async (req, reply) => {
    const parsed = SubmitGuessSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id: roundId } = req.params as { id: string };

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const round = await getRound(pool, roundId);
    if (!round) {
      return reply.code(404).send({ error: "ROUND_NOT_FOUND", message: "round not found" });
    }
    if (round.status !== "drawing") {
      return reply.code(409).send({ error: "ROUND_NOT_DRAWING", message: "round is not in drawing state" });
    }

    const correct = parsed.data.guess.toLowerCase() === round.word.toLowerCase();
    const guess = await submitGuess(pool, {
      id: randomUUID(),
      round_id: roundId,
      user_id: player.userId,
      username: player.username,
      guess: parsed.data.guess,
      correct,
    });

    if (correct) {
      await endRound(pool, roundId, player.userId);
    }

    // A wrong guess must not disclose the answer. On a correct guess the round
    // has just ended, so revealing the word is the normal post-round show.
    return reply.send({ guess, correct, ...(correct ? { word: round.word } : {}) });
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
