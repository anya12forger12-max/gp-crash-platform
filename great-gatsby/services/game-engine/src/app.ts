import { randomUUID } from "node:crypto";
import { z } from "zod";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GameEngineEnv } from "./env.js";
import { getPool, closePool, createSession, getSession, endSession, joinSession, listSessionPlayers, type GameSession, type SessionPlayer } from "./db.js";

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
  role?: string;
};

const ADMIN_ROLES = new Set(["superadmin", "finance", "risk", "support", "admin"]);

export function isAdminViewer(role: string | undefined): boolean {
  return typeof role === "string" && ADMIN_ROLES.has(role);
}

/**
 * Ending a session is a host decision. The host comes from the stored session
 * row, never from the request; an admin step-in is allowed as the documented
 * exception. Being merely logged in (or even seated as a player) is not enough.
 */
export function canEndSession(session: GameSession, userId: string, admin: boolean): boolean {
  return admin || session.host_id === userId;
}

/** A session's players are participant data: strangers must not list the seated users. */
export function canReadSession(players: SessionPlayer[], userId: string, admin: boolean): boolean {
  return admin || players.some((player) => player.user_id === userId);
}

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

  const verifiedUser = async (req: FastifyRequest): Promise<JWTPayload> => {
    const token = req.headers.authorization?.replace("Bearer ", "");
    if (!token) throw new Error("missing bearer token");
    return app.jwt.verify<JWTPayload>(token);
  };

  // ---------- create session ----------
  app.post("/v1/game/sessions", async (req, reply) => {
    const parsed = CreateSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }

    const decoded = await verifiedUser(req);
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
    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);

    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    const players = await listSessionPlayers(pool, id);
    if (!canReadSession(players, decoded.userId, admin)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "not a player in this session" });
    }
    return reply.send({ session, players });
  });

  // ---------- join session ----------
  app.post("/v1/game/sessions/:id/join", async (req, reply) => {
    const parsed = JoinSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    if (id !== parsed.data.session_id) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: "session_id does not match the URL" });
    }

    const decoded = await verifiedUser(req);
    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    if (session.status !== "waiting") {
      return reply.code(409).send({ error: "SESSION_NOT_WAITING", message: "session is not accepting players" });
    }

    const player = await joinSession(pool, id, decoded.userId);
    return reply.send({ player });
  });

  // ---------- end session ----------
  app.post("/v1/game/sessions/:id/end", async (req, reply) => {
    const { id } = req.params as { id: string };
    const decoded = await verifiedUser(req);
    const admin = isAdminViewer(decoded.role);

    const pool = getPool(env.DATABASE_URL);
    const session = await getSession(pool, id);
    if (!session) {
      return reply.code(404).send({ error: "SESSION_NOT_FOUND", message: "session not found" });
    }
    if (!canEndSession(session, decoded.userId, admin)) {
      return reply.code(403).send({ error: "FORBIDDEN", message: "only the host or an admin may end a session" });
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
