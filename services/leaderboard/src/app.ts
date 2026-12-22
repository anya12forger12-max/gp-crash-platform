import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type LeaderboardEnv } from "./env.js";
import {
  getPool,
  closePool,
  recordGameResult,
  getLeaderboard,
  deleteUserData,
  getUserBestScores,
  getUserStats,
  publishResultScore,
  scoreFromResult,
  MAX_LEADERBOARD_SCORE,
} from "./db.js";

export { scoreFromResult, MAX_LEADERBOARD_SCORE };

// Strict: a `score` in the body is a contract violation, not a value to ignore.
export const SubmitScoreSchema = z
  .object({
    game_type: z.string().min(1).max(32),
    result_id: z.string().uuid(),
  })
  .strict();

export const RecordResultSchema = z
  .object({
    id: z.string().uuid(),
    user_id: z.string().uuid(),
    username: z.string().min(1).max(32),
    game_type: z.string().min(1).max(32),
    result_value: z.number().int().min(0),
  })
  .strict();

type JWTPayload = {
  userId: string;
  username: string;
};

/** Constant-time comparison for the machine-to-machine result feed. */
export function serviceTokenOk(headers: Record<string, unknown>, expected: string | undefined): boolean {
  if (typeof expected !== "string" || expected.length === 0) return false;
  const raw = headers["x-service-token"];
  if (typeof raw !== "string" || raw.length === 0) return false;
  const supplied = createHash("sha256").update(raw).digest();
  const wanted = createHash("sha256").update(expected).digest();
  return timingSafeEqual(supplied, wanted);
}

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
    // Public ranking only; never apply this to a player-scoped route.
    reply.header("cache-control", "public, max-age=15");
    return reply.send({ gameType, entries });
  });

  // ---------- record an authoritative result (service token only) ----------
  app.post("/internal/leaderboard/results", async (req, reply) => {
    if (!serviceTokenOk(req.headers as Record<string, unknown>, env.SERVICE_TOKEN)) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid service token" });
    }
    const parsed = RecordResultSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const pool = getPool(env.DATABASE_URL);
    const result = await recordGameResult(pool, parsed.data);
    return reply.send({ result });
  });

  // ---------- erasure cascade from account closure (service token only) ----------
  app.delete("/internal/users/:userId", async (req, reply) => {
    if (!serviceTokenOk(req.headers as Record<string, unknown>, env.SERVICE_TOKEN)) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid service token" });
    }
    const { userId } = req.params as { userId: string };
    if (!z.string().uuid().safeParse(userId).success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "userId must be a uuid" });
    }
    const deleted = await deleteUserData(getPool(env.DATABASE_URL), userId);
    return reply.send({ success: true, data: deleted });
  });

  // ---------- publish a score from an authoritative result ----------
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
    // The result_id is just a reference: score computation happens inside the
    // DB transaction that consumes it, from the stored authoritative value.
    const published = await publishResultScore(pool, {
      result_id: parsed.data.result_id,
      user_id: decoded.userId,
      game_type: parsed.data.game_type,
    });
    if (!published.ok) {
      switch (published.reason) {
        case "not_found":
          return reply.code(404).send({ error: "NOT_FOUND", message: "game result not found" });
        case "owner_mismatch":
          return reply.code(403).send({ error: "FORBIDDEN", message: "result belongs to another player" });
        case "game_type_mismatch":
          return reply.code(400).send({ error: "VALIDATION_ERROR", message: "game_type does not match the result" });
        case "already_used":
          return reply.code(409).send({ error: "DUPLICATE", message: "result already published" });
        default:
          return reply.code(422).send({ error: "VALIDATION_ERROR", message: "invalid score" });
      }
    }
    return reply.code(201).send({ entry: published.entry });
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
    // Independent reads; awaiting them in series needlessly doubled /me latency.
    const [entries, stats] = await Promise.all([
      getUserBestScores(pool, decoded.userId),
      getUserStats(pool, decoded.userId),
    ]);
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
