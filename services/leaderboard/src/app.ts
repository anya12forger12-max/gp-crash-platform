import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type LeaderboardEnv } from "./env.js";
import {
  getPool,
  closePool,
  createLeaderboardEntry,
  getLeaderboard,
  getUserBestScores,
  getUserStats,
} from "./db.js";

const SubmitScoreSchema = z.object({
  game_type: z.string().min(1).max(32),
  score: z.coerce.number().int().min(0),
});

type JWTPayload = {
  userId: string;
  username: string;
};

export async function buildLeaderboardService(env: LeaderboardEnv): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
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

  // ---------- submit score (auth required) ----------
  app.post("/v1/leaderboard/scores", async (req, reply) => {
    const parsed = SubmitScoreSchema.safeParse(req.body);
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
    const entry = await createLeaderboardEntry(pool, {
      user_id: decoded.userId,
      username: decoded.username,
      game_type: parsed.data.game_type,
      score: parsed.data.score,
    });

    return reply.code(201).send({ entry });
  });

  // ---------- get user scores (auth required) ----------
  app.get("/v1/leaderboard/me", async (req, reply) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const entries = await getUserBestScores(pool, decoded.userId);
    const stats = await getUserStats(pool, decoded.userId);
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
