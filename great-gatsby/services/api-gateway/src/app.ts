import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";

import { type GatewayEnv } from "./env.js";

type JWTPayload = {
  userId: string;
  username: string;
};

const PUBLIC_ROUTES = new Set([
  "GET /v1/auth/register",
  "POST /v1/auth/register",
  "GET /v1/auth/login",
  "POST /v1/auth/login",
  "GET /v1/chat/rooms",
  "GET /v1/leaderboard/",
]);

/** `req.url` is the concrete request path; `req.routerPath` is the route pattern. */
function requestPath(req: FastifyRequest): string {
  return req.url.split("?")[0] ?? "/";
}

function isPublicRoute(method: string, path: string): boolean {
  if (PUBLIC_ROUTES.has(`${method} ${path}`)) return true;
  // The concrete leaderboard path has a game type where the route has a param.
  return method === "GET" && /^\/v1\/leaderboard\/[^/]+\/?$/.test(path);
}

function upstreamPath(req: FastifyRequest, prefix: string): string {
  const queryIndex = req.url.indexOf("?");
  const query = queryIndex === -1 ? "" : req.url.slice(queryIndex);
  return requestPath(req).replace(prefix, "") + query;
}

export async function buildGatewayService(env: GatewayEnv): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  await app.register(cors, { origin: env.CORS_ORIGIN?.split(",") ?? ["http://localhost:5173"] });
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    sign: { expiresIn: Math.floor(900) },
  });
  // Auth middleware for protected routes
  app.addHook("onRequest", async (req, reply) => {
    if (isPublicRoute(req.method, requestPath(req))) return;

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

  // ---------- health ----------
  app.get("/v1/health", async (_req, reply) => {
    return reply.send({ status: "ok", service: "api-gateway" });
  });

  // ---------- proxy to auth ----------
  app.all("/v1/auth/*", async (req, reply) => {
    return proxyRequest(req, reply, env.AUTH_URL, upstreamPath(req, "/v1/auth"));
  });

  // ---------- proxy to chat ----------
  app.all("/v1/chat/*", async (req, reply) => {
    return proxyRequest(req, reply, env.CHAT_URL, upstreamPath(req, "/v1/chat"));
  });

  // ---------- proxy to game-engine ----------
  app.all("/v1/game/*", async (req, reply) => {
    return proxyRequest(req, reply, env.GAME_ENGINE_URL, upstreamPath(req, "/v1/game"));
  });

  // ---------- proxy to pictionary ----------
  app.all("/v1/pictionary/*", async (req, reply) => {
    return proxyRequest(req, reply, env.PICTIONARY_URL, upstreamPath(req, "/v1/pictionary"));
  });

  // ---------- proxy to codenames ----------
  app.all("/v1/codenames/*", async (req, reply) => {
    return proxyRequest(req, reply, env.CODENAMES_URL, upstreamPath(req, "/v1/codenames"));
  });

  // ---------- proxy to gin-rummy ----------
  app.all("/v1/gin-rummy/*", async (req, reply) => {
    return proxyRequest(req, reply, env.GIN_RUMMY_URL, upstreamPath(req, "/v1/gin-rummy"));
  });

  // ---------- proxy to leaderboard ----------
  app.all("/v1/leaderboard/*", async (req, reply) => {
    return proxyRequest(req, reply, env.LEADERBOARD_URL, upstreamPath(req, "/v1/leaderboard"));
  });

  return app;
}

async function proxyRequest(
  req: FastifyRequest,
  reply: FastifyReply,
  target: string,
  path: string,
): Promise<void> {
  try {
    const url = new URL(path, target);
    const headers: Record<string, string> = {};
    if (req.headers.authorization) {
      headers.authorization = req.headers.authorization;
    }
    if (req.headers["content-type"]) {
      headers["content-type"] = req.headers["content-type"];
    }

    const res = await fetch(url.toString(), {
      method: req.method,
      headers,
      body: req.body ? JSON.stringify(req.body) : undefined,
    });

    reply.status(res.status);
    for (const [key, value] of Object.entries(res.headers as unknown as Record<string, string>)) {
      reply.header(key, value);
    }
    const body = await res.text();
    return reply.send(body);
  } catch (err) {
    req.log.error(err, "proxy error");
    return reply.code(502).send({ error: "BAD_GATEWAY", message: "upstream service unavailable" });
  }
}
