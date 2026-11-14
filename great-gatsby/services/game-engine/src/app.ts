import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GameEngineEnv } from "./env.js";
import { getPool, closePool, createSession, getSession, endSession, joinSession, listSessionPlayers } from "./db.js";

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

const CreateSessionSchema = z.object({
  game_type: z.enum(["crash", "roulette", "slot", "pictionary", "codenames", "gin-rummy"]),
});

const JoinSessionSchema = z.object({
  session_id: z.string().uuid(),
});

type JWTPayload = {
  userId: string;
  username: string;
};

export async function buildGameEngineService(env: GameEngineEnv): Promise<FastifyInstance> {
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

  // ---------- create session ----------
  app.post("/v1/game/sessions", async (req, reply) => {
    const parsed = CreateSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    // Get user from JWT
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const token = authHeader.replace("Bearer ", "");
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const session = await createSession(pool, {
      id: randomUUID(),
      game_type: parsed.data.game_type,
      host_id: decoded.userId,
    });

    // Host joins the session
    await joinSession(pool, session.id, decoded.userId);

    return reply.code(201).send({ session });
  });

  // ---------- get session ----------
  app.get("/v1/game/sessions/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    const players = await listSessionPlayers(pool, id);
    return reply.send({ session, players });
  });

  // ---------- join session ----------
  app.post("/v1/game/sessions/:id/join", async (req, reply) => {
    const parsed = JoinSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "missing bearer token" });
    }
    const decoded = await app.jwt.verify<JWTPayload>(token);

    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, parsed.data.session_id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    if (session.status !== "waiting") {
      return reply.code(409).send({ error: "SESSION_NOT_WAITING", message: "session is not accepting players" });
    }

    const player = await joinSession(pool, parsed.data.session_id, decoded.userId);
    return reply.send({ player });
  });

  // ---------- end session ----------
  app.post("/v1/game/sessions/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const pool = getPool(env.DATABASE_URL);
    await endSession(pool, id);
    return reply.send({ ok: true });
  });

  // ---- health and readiness ----
  // The generated stack health-checks every service on /health, so a service
  // without it is reported unhealthy while serving perfectly.
  app.get("/health", async () => ({ status: "ok", service: "game-engine" }));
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
