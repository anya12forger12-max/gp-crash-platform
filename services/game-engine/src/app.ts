import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GameEngineEnv } from "./env.js";
import { accessIdentity, ACCESS_TOKEN_VERIFY_OPTIONS, type AccessIdentity } from "./identity.js";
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

type RequestWithIdentity = FastifyRequest & { player?: AccessIdentity };

const playerOf = (req: FastifyRequest): AccessIdentity => (req as RequestWithIdentity).player!;

export async function buildGameEngineService(env: GameEngineEnv): Promise<FastifyInstance> {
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
      // fast-jwt's verify<T> requires an object/string payload type; `unknown`
      // does not satisfy that constraint even though accessIdentity narrows it.
      const identity = accessIdentity(await app.jwt.verify<Record<string, unknown>>(token));
      if (!identity) {
        return reply.code(401).send({ error: "UNAUTHORIZED", message: "invalid access token" });
      }
      (req as RequestWithIdentity).player = identity;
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

    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const session = await createSession(pool, {
      id: randomUUID(),
      game_type: parsed.data.game_type,
      host_id: player.userId,
    });

    // Host joins the session
    await joinSession(pool, session.id, player.userId);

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

    const player = playerOf(req);

    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, parsed.data.session_id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    if (session.status !== "waiting") {
      return reply.code(409).send({ error: "SESSION_NOT_WAITING", message: "session is not accepting players" });
    }

    const joined = await joinSession(pool, parsed.data.session_id, player.userId);
    return reply.send({ player: joined });
  });

  // ---------- end session ----------
  app.post("/v1/game/sessions/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const player = playerOf(req);
    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    // Only the host or someone who actually joined may end the session. The
    // caller's id comes from the verified `sub` claim, not the request body.
    const participants = await listSessionPlayers(pool, id);
    if (session.host_id !== player.userId && !participants.some((p) => p.user_id === player.userId)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a session participant" });
    }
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
