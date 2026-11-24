import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type LeaderboardEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
import {
  getPool,
  closePool,
  upsertBestScore,
  getLeaderboard,
  getUserBestScores,
  getUserStats,
} from "./db.js";
import {
  scoreEventMatches,
  serviceTokenMatches,
  type ScoreSubmittedEvent,
} from "./score-event.js";

/**
 * A signed result from Game/History, never a player-supplied number. The
 * signature is checked over the canonical payload with the service token, and
 * the carried game result must agree with the score being recorded.
 */
const SubmitScoreSchema = z.object({
  type: z.literal("score.submitted"),
  eventId: z.string().min(1),
  user_id: z.string().uuid(),
  username: z.string().min(1).max(32),
  game_type: z.string().min(1).max(32),
  score: z.number().int().min(0),
  result: z.object({
    game: z.string().min(1).max(32),
    betId: z.string().min(1),
    status: z.enum(["cashed_out", "completed"]),
    score: z.number().int().min(0),
    userId: z.string().uuid(),
  }),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});

export async function buildLeaderboardService(env: LeaderboardEnv): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
    verify: ACCESS_TOKEN_VERIFY_OPTIONS,
  });

  // ---------- get leaderboard (public) ----------
  app.get("/v1/leaderboard/:gameType", async (req, reply) => {
    const { gameType } = req.params as { gameType: string };
    const limit = (req.query as { limit?: string }).limit
      ? Number((req.query as { limit?: string }).limit)
      : 50;
    const pool = getPool(env.DATABASE_URL);
    const entries = await getLeaderboard(pool, gameType, limit);
    return reply.send({ gameType, entries });
  });

  // ---------- submit score (service-to-service only) ----------
  app.post("/v1/leaderboard/scores", async (req, reply) => {
    // A player token is deliberately not accepted here: the body carries the
    // player id, so accepting one would let any caller write any standings.
    if (!serviceTokenMatches(req.headers["x-service-token"], env.SERVICE_TOKEN)) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid service token" });
    }
    const parsed = SubmitScoreSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const event: ScoreSubmittedEvent = parsed.data;
    if (!scoreEventMatches(event, env.SERVICE_TOKEN)) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid score signature" });
    }
    // The result comes from the game, so it must name the same player, game and
    // score the event claims. A mismatch is a forged or mixed-up result.
    if (
      event.result.userId !== event.user_id ||
      event.result.game !== event.game_type ||
      event.result.score !== event.score
    ) {
      return reply.code(422).send({ error: "RESULT_MISMATCH", message: "score does not match game result" });
    }

    const pool = getPool(env.DATABASE_URL);
    const entry = await upsertBestScore(pool, {
      user_id: event.user_id,
      username: event.username,
      game_type: event.game_type,
      score: event.score,
    });
    if (!entry) return reply.send({ ok: true, updated: false });
    return reply.code(201).send({ entry });
  });

  // ---------- get user scores (auth required) ----------
  app.get("/v1/leaderboard/me", async (req, reply) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    let identity: AccessIdentity | null;
    try {
      identity = accessIdentity(await app.jwt.verify<Record<string, unknown>>(token));
    } catch {
      identity = null;
    }
    if (!identity) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid access token" });
    }

    const pool = getPool(env.DATABASE_URL);
    const entries = await getUserBestScores(pool, identity.userId);
    const stats = await getUserStats(pool, identity.userId);
    return reply.send({ entries, stats });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "leaderboard" }));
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
