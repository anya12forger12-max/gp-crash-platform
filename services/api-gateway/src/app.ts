import { canonicalClientIp, parseTrustedProxies, registerErrorHandler, fetchWithTimeout } from "@gp/config";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "jsonwebtoken";
import type { Redis } from "ioredis";
import { installUpgradeProxy } from "./ws-proxy.js";
import { allowedOrigin, parseOrigins, type CorsConfig } from "./cors.js";
import { checkRateLimit } from "./ratelimit.js";
import { checkResponsibleGaming, classify } from "./responsible-gaming.js";
import type { GatewayEnv } from "./env.js";
import {
  ADMIN_TOKEN_ISSUER,
  ADMIN_TOKEN_TYPE,
  ERROR_CODES,
  isAdminRole,
  type AdminRole,
  type ApiErrorResponse,
  type ApiSuccessResponse,
} from "@gp/shared-types";

declare module "fastify" {
  interface FastifyRequest {
    gateway?: GatewayContext;
    /** Exact provider bytes for HMAC-authenticated payment webhooks. */
    rawBody?: string;
  }
}

const PUBLIC_PATHS = new Set<string>([
  "/v1/auth/register",
  "/v1/auth/login",
  "/v1/auth/refresh",
  // Password recovery is explicitly unauthenticated (02_API.md / 06_FRONTEND.md):
  // a logged-out player has no bearer token to present here.
  "/v1/auth/password/forgot",
  "/v1/auth/password/reset",
  "/v1/app/version",
  "/v1/payments/webhook/crypto",
  "/v1/payments/webhook/fiat",
  // Admin login mints the admin JWT from email+password+TOTP (no bearer yet).
  "/v1/admin/auth/login",
  // Public leaderboard history carries no player-specific data; `/api/my-info`
  // is deliberately absent because it returns the caller's bet history and is
  // bound to the bearer token rather than a guessable display name.
  "/api/get-day-history",
  "/api/get-month-history",
  "/api/get-year-history",
  "/socket.io",
  "/socket.io/",
  // Documented public contract endpoint (docs/specs/02_API.md); it contains no
  // player data. A bearer gate here made the published API surface unreadable.
  "/docs",
]);

/**
 * Public paths that carry credentials and therefore get the tight per-IP
 * budget (admin prompt §B.1: public endpoints 10 req/min per IP).
 *
 * Deliberately excluded:
 * - `/v1/payments/webhook/*` — machine-to-machine provider callbacks that are
 *   bursty by design and authenticated by provider signature, not by a
 *   user credential. A login-rate limiter here would silently drop real
 *   payment callbacks (i.e. lose deposits) during a provider burst.
 * - `/v1/app/version` — unauthenticated, returns no secret, and is called once
 *   per app launch. Behind carrier-grade NAT many players share one public IP,
 *   so a 10/min cap would throttle ordinary users.
 */
const RATE_LIMITED_PUBLIC_PATHS = new Set<string>([
  "/v1/auth/register",
  "/v1/auth/login",
  "/v1/auth/refresh",
  // OTP guessing is credential guessing too: keep recovery on the same tight
  // per-IP budget as login while leaving the routes anonymous.
  "/v1/auth/password/forgot",
  "/v1/auth/password/reset",
  "/v1/admin/auth/login",
]);

/**
 * 02_API.md §Gateway + OPENCODE_REST_API_MASTER_PROMPT.md §2 — route prefix →
 * upstream service. `/v1/user` (auth-owned profile/settings) used to 404
 * because only the bare service name was mapped; `/v1/history` remains on the
 * history service.
 *
 * The two leaderboard surfaces are distinct APIs that share a prefix. History
 * owns the aggregated `/v1/leaderboard`, `/v1/leaderboard/categorised` and
 * `/v1/leaderboard/top-wins` endpoints the web client reads; the dedicated
 * service owns `/v1/leaderboard/:gameType`, `/v1/leaderboard/me` and
 * `/v1/leaderboard/scores`. `HISTORY_LEADERBOARD_PATHS` splits them by full
 * path so neither contract is silently replaced by a 404 or the wrong shape.
 */
const ROUTE_MAP: Record<string, keyof Pick<
  GatewayEnv,
  | "AUTH_URL" | "WALLET_URL" | "GAME_URL" | "REALTIME_URL"
  | "HISTORY_URL" | "PAYMENT_URL" | "VIP_URL" | "REFERRAL_URL"
  | "OTA_URL" | "ADMIN_RISK_URL" | "REWARDS_URL" | "TOURNAMENTS_URL"
  | "RESPONSIBLE_GAMING_URL" | "PROMOTIONS_URL"
  | "CHAT_URL" | "CODENAMES_URL" | "GAME_ENGINE_URL" | "GIN_RUMMY_URL"
  | "LEADERBOARD_URL" | "PICTIONARY_URL"
>> = {
  auth: "AUTH_URL",
  // auth also owns the player profile/settings surface
  user: "AUTH_URL",
  wallet: "WALLET_URL",
  games: "GAME_URL",
  realtime: "REALTIME_URL",
  history: "HISTORY_URL",
  // Default owner for the prefix; HISTORY_LEADERBOARD_PATHS overrides the
  // three history-owned aggregate routes before the prefix lookup.
  leaderboard: "LEADERBOARD_URL",
  payments: "PAYMENT_URL",
  vip: "VIP_URL",
  referral: "REFERRAL_URL",
  app: "OTA_URL",
  admin: "ADMIN_RISK_URL",
  // The rewards and tournaments services existed with logic, schemas and
  // contracts but no route through the gateway, so nothing a client could call
  // reached them. Both are player-scoped, so they receive the identity header.
  rewards: "REWARDS_URL",
  tournaments: "TOURNAMENTS_URL",
  // Promotions owns the player-facing catalogue and claim rail. It is
  // player-scoped (like rewards), so it stays authenticated and receives the
  // identity header the service needs to attribute a claim.
  promotions: "PROMOTIONS_URL",
  // Forked game services from great-gatsby. They were deployed by the generators
  // but had no gateway prefixes, so every public call to them 404'd. All are
  // player-scoped and keep the normal bearer gate and identity headers.
  chat: "CHAT_URL",
  codenames: "CODENAMES_URL",
  "game-engine": "GAME_ENGINE_URL",
  "gin-rummy": "GIN_RUMMY_URL",
  pictionary: "PICTIONARY_URL",
  // The responsible-gaming *player* surface is served under `/v1/player/...`
  // (limits, exclusions, attestation) -- that is the prefix the web client calls,
  // so `player` is the key that has to be mapped. Mapping only a
  // `responsible-gaming` key left all three endpoints at 404: the client could
  // not read or set its own limits, self-exclude, or record an age/KYC
  // attestation. `responsible-gaming` is kept for callers that use the service's
  // own name, but the client path is the one that matters.
  player: "RESPONSIBLE_GAMING_URL",
  "responsible-gaming": "RESPONSIBLE_GAMING_URL",
};

/**
 * Most upstreams serve the same path the client asked for. The game engine is
 * the exception: its own API is mounted at `/v1/game/...`, but the gateway's
 * canonical prefix is the service name (`/v1/game-engine/...`). Rewrite only the
 * prefix so the service's documented routes are reachable without colliding
 * with the core game service's `/v1/games/...` surface. The rest of the path and
 * the query string are forwarded untouched.
 */
const UPSTREAM_PATH_PREFIX: Record<string, string> = {
  "game-engine": "/v1/game",
};

/** Aggregate leaderboards are served by history, not by the game-scoped service. */
const HISTORY_LEADERBOARD_PATHS = new Set([
  "/v1/leaderboard",
  "/v1/leaderboard/categorised",
  "/v1/leaderboard/top-wins",
]);

function mintRequestId(): string {
  return randomUUID();
}

/**
 * @fastify/cors origin matcher (9.x OriginFunction). Non-browser requests
 * (no Origin header) get no ACAO header (fine for curl); browser Origins must
 * be allowlisted via allowedOrigin() or they get no ACAO header either.
 */
function matchOrigin(cfg: CorsConfig) {
  return (origin: string | undefined, callback: (err: Error | null, origin: string | boolean | RegExp) => void) => {
    if (origin === undefined) return callback(null, false);
    callback(null, allowedOrigin(origin, cfg) ?? false);
  };
}

function isPublic(path: string): boolean {
  // Socket.IO may append a namespace/engine segment after the mount point;
  // the auth hook must not turn those polling calls into 401s.
  return PUBLIC_PATHS.has(path) || path === "/socket.io" || path.startsWith("/socket.io/");
}

function extractBearer(authorization: string | undefined): string | null {
  if (!authorization || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

type VerifiedJwt =
  | { ok: true; userId: string; deviceId: string | null; role: string; sessionId: string | null }
  | { ok: false };

function verifyJwt(token: string, secret: string, strictClaims = false): VerifiedJwt {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof decoded === "string" || typeof decoded.sub !== "string") {
      return { ok: false };
    }
    // Production tokens always carry these; a token signed with the access
    // secret but minted for another issuer or token type must not be accepted
    // as a player credential. Loose mode exists only for hand-minted test JWTs.
    if (strictClaims && (decoded.iss !== "gp-auth" || decoded.type !== "access")) {
      return { ok: false };
    }
    // A production/staging access token is always bound to a revocable
    // session. Accepting a sid-less token would let an old signing-key artifact
    // or a token minted for another purpose skip the liveness check below.
    if (strictClaims && typeof decoded.sid !== "string") {
      return { ok: false };
    }
    const userId = decoded.sub;
    const role = typeof decoded.role === "string" ? decoded.role : "player";
    const deviceId = typeof decoded.deviceId === "string" ? decoded.deviceId : null;
    // Access tokens minted by auth carry `sid`; older tokens (and hand-minted
    // test tokens) do not, so keep it optional rather than rejecting them.
    const sessionId = typeof decoded.sid === "string" ? decoded.sid : null;
    return { ok: true, userId, deviceId, role, sessionId };
  } catch {
    return { ok: false };
  }
}

type VerifiedAdminJwt =
  | { ok: true; adminId: string; role: AdminRole }
  | { ok: false };

/**
 * Admin tokens are issued by the admin-risk service with `ADMIN_JWT_SECRET`
 * (not the player `JWT_ACCESS_SECRET`) and carry a `type: "admin_access"`
 * discriminator plus a role claim (02_API.md L28). The gateway only checks that
 * the token is a well-formed, unexpired admin token with a known role —
 * per-endpoint RBAC is enforced by the admin-risk service, which additionally
 * re-checks the ip/user-agent session binding.
 */
function verifyAdminJwt(token: string, secret: string): VerifiedAdminJwt {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      issuer: ADMIN_TOKEN_ISSUER,
    });
    if (typeof decoded === "string" || decoded.type !== ADMIN_TOKEN_TYPE) {
      return { ok: false };
    }
    if (typeof decoded.sub !== "string" || !isAdminRole(decoded.role)) {
      return { ok: false };
    }
    return { ok: true, adminId: decoded.sub, role: decoded.role };
  } catch {
    return { ok: false };
  }
}

function success<T>(data: T, requestId: string | undefined): ApiSuccessResponse<T> {
  return { request_id: requestId ?? "", success: true, data };
}

function deny(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  retryAfterMs?: number,
): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = {
    request_id: requestId,
    error: {
      code,
      message,
      ...(retryAfterMs !== undefined
        ? { retryAfter: Math.ceil(retryAfterMs / 1000) }
        : {}),
    },
  };
  return reply.code(status).send(body);
}

interface OpenApiDoc {
  openapi?: string;
  info?: Record<string, unknown>;
  servers?: unknown[];
  paths?: Record<string, Record<string, unknown>>;
  components?: Record<string, Record<string, unknown>>;
  tags?: Array<{ name: string; [key: string]: unknown }>;
}

let openApiJson: Promise<Record<string, unknown>> | null = null;

/**
 * docs/specs/02_API.md requires one OpenAPI document at `/docs`. The per-service
 * YAML files are the source of truth; merge them instead of duplicating a spec
 * that drifts the moment an endpoint changes. Resolve paths from this module,
 * not process.cwd(): the image runs from /app while tests run from the package.
 */
async function consolidatedOpenApi(): Promise<Record<string, unknown>> {
  if (openApiJson) return openApiJson;
  openApiJson = (async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = fileURLToPath(new URL("../../..", import.meta.url));
    const merged: Required<Pick<OpenApiDoc, "openapi" | "info" | "servers" | "paths" | "components" | "tags">> = {
      openapi: "3.0.3",
      info: {
        title: "GP Platform API",
        version: "0.1.0",
        description: "Consolidated gateway and service API surface; per-service openapi.yaml files remain authoritative.",
      },
      servers: [{ url: "http://localhost:8080" }],
      paths: {},
      components: {},
      tags: [],
    };
    for (const entry of await readdir(join(root, "services"), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let text: string;
      try {
        text = await readFile(join(root, "services", entry.name, "openapi.yaml"), "utf-8");
      } catch {
        continue;
      }
      const spec = parseYaml(text) as OpenApiDoc | null;
      if (!spec || typeof spec !== "object") continue;
      for (const [path, operations] of Object.entries(spec.paths ?? {})) {
        merged.paths[path] = { ...(merged.paths[path] ?? {}), ...operations };
      }
      for (const [section, values] of Object.entries(spec.components ?? {})) {
        if (!values || typeof values !== "object") continue;
        merged.components[section] = { ...(merged.components[section] ?? {}), ...values };
      }
      for (const tag of spec.tags ?? []) {
        if (tag && typeof tag.name === "string" && !merged.tags.some((t) => t.name === tag.name)) {
          merged.tags.push(tag);
        }
      }
    }
    return merged as unknown as Record<string, unknown>;
  })().catch((err: unknown) => {
    openApiJson = null;
    throw err;
  });
  return openApiJson;
}

/** Outbound fetch-based proxy (overridable in tests via opts.proxy). */
async function defaultProxy(
  url: string,
  init: RequestInit,
): Promise<{ status: number; headers: Headers; body: string }> {
  const res = await fetchWithTimeout(url, { ...init, timeoutMs: 2000 });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

type ProxyResult = { status: number; headers: Headers; body: string };

/** Legacy `/api/*` routes are a fixed compatibility surface, never a wildcard proxy. */
function aviatorApiTarget(path: string, realtimeUrl: string | undefined): { url: string; method: "GET" | "POST" } | null {
  if (!realtimeUrl) return null;
  switch (path) {
    case "/api/my-info":
      return { url: `${realtimeUrl}/internal/aviator/my-info`, method: "POST" };
    case "/api/get-day-history":
      return { url: `${realtimeUrl}/internal/aviator/history/day`, method: "GET" };
    case "/api/get-month-history":
      return { url: `${realtimeUrl}/internal/aviator/history/month`, method: "GET" };
    case "/api/get-year-history":
      return { url: `${realtimeUrl}/internal/aviator/history/year`, method: "GET" };
    default:
      return null;
  }
}

/**
 * Rewrite the original client's `/socket.io/?EIO=...` polling requests to the
 * realtime service, tagging them as legacy so the socket handshake may wait for
 * `enterRoom`. Every query parameter (EIO, transport, sid, t) survives: dropping
 * `sid` would make Socket.IO treat each poll as a new connection.
 */
function buildAviatorPollingUrl(realtimeUrl: string, reqUrl: string): string {
  const target = new URL("/socket.io/", realtimeUrl);
  const incoming = new URL(reqUrl, "http://x");
  for (const key of incoming.searchParams.keys()) {
    if (key === "token") continue;
    target.searchParams.set(key, incoming.searchParams.get(key) ?? "");
  }
  target.searchParams.set("aviator", "1");
  return target.toString();
}

/** Socket.IO long polls stay open for seconds; the generic 2s API budget is too tight. */
async function defaultSocketProxy(url: string, init: RequestInit): Promise<ProxyResult> {
  const res = await fetchWithTimeout(url, { ...init, timeoutMs: 30_000 });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

export interface GatewayBuildOptions {
  env: GatewayEnv;
  /** Injected Redis — ioredis-mock in tests, real ioredis in prod. */
  redis: Redis;
  /** Override for outbound proxying (defaults to global fetch). */
  proxy?: (url: string, init: RequestInit) => Promise<{ status: number; headers: Headers; body: string }>;
  /** Socket.IO polling needs a longer timeout than the generic 2s API proxy. */
  socketProxy?: (url: string, init: RequestInit) => Promise<{ status: number; headers: Headers; body: string }>;
  /**
   * Override for responsible-gaming enforcement.
   *
   * Injectable for the same reason `proxy` is: tests need to exercise the
   * gateway without a live responsible-gaming service, and the FAIL-CLOSED
   * behaviour must not be weakened to accommodate them. The default is the real
   * check; a test that wants to assert the real behaviour calls it directly
   * rather than stubbing it here.
   */
  responsibleGaming?: typeof checkResponsibleGaming;
}

export interface GatewayContext {
  userId: string;
  deviceId: string | null;
  role: string;
  sessionId: string | null;
  requestId: string;
}

/**
 * Per-IP budget for raw WebSocket upgrades.
 *
 * `checkRateLimit` only falls back to its `ip` argument when `keyUser` is null;
 * passing a constant there collapses every client into one global bucket, so
 * one noisy (or hostile) client can exhaust the allowance for everyone. The IP
 * has to be part of the key, exactly as it is for admin and Aviator REST calls.
 */
export function socketUpgradeRateLimit(redis: Redis, env: GatewayEnv) {
  return async (ip: string) => {
    const d = await checkRateLimit(
      redis,
      `ws:ip:${ip}`,
      ip,
      env.RATE_LIMIT_MAX_REQUESTS,
      env.RATE_LIMIT_WINDOW_MS,
      "gateway",
    );
    return { allowed: d.allowed, retryAfterMs: d.retryAfterMs };
  };
}

export async function buildGateway(opts: GatewayBuildOptions): Promise<FastifyInstance> {
  const { env, redis } = opts;
  // Only unit tests mint hand-written tokens without issuer/type/sid. Every
  // deployable environment — including staging — enforces the real contract.
  const strictAuth = env.NODE_ENV !== "test";
  const corsOrigins = parseOrigins(env.CORS_ORIGIN, env.NODE_ENV === "production");
  const proxy = opts.proxy ?? defaultProxy;
  const socketProxy = opts.socketProxy ?? defaultSocketProxy;
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    genReqId: mintRequestId,
    // The deployment spec fronts the gateway with nginx, which overwrites
    // X-Forwarded-For with $remote_addr (09_DEPLOYMENT.md L103-105). Trust only
    // configured proxy peers: `true` let any direct caller choose its own IP
    // for admin token binding, audit IPs and rate limits.
    trustProxy: env.TRUSTED_PROXY_IPS,
  });
  registerErrorHandler(app);

  /**
   * Payment providers sign the exact bytes they sent. Parsing and re-serialising
   * the body here changes whitespace, key order and non-ASCII escaping, so the
   * downstream HMAC check fails for legitimate callbacks and deposits are never
   * credited. Capture the raw bytes on the webhook paths only, then hand a copy
   * of the same stream back to Fastify's normal JSON parser.
   */
  app.addHook("preParsing", async (req, _reply, payload) => {
    if (!req.url?.startsWith("/v1/payments/webhook/")) return payload;
    if (!payload) return payload;
    const chunks: Buffer[] = [];
    if (typeof payload === "string") {
      chunks.push(Buffer.from(payload, "utf8"));
    } else if (Buffer.isBuffer(payload)) {
      chunks.push(payload);
    } else {
      for await (const chunk of payload as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks);
    req.rawBody = raw.toString("utf8");
    return Readable.from([raw]);
  });

  // Baseline response headers. This is a JSON API that fronts every other
  // service, so it is the one place that has to get these right on behalf of all
  // of them: no stack disclosure, a referrer policy, and HSTS in production.
  await app.register(helmet, {
    contentSecurityPolicy: false, // JSON API; no HTML is rendered here
    crossOriginResourcePolicy: { policy: "same-site" },
    referrerPolicy: { policy: "no-referrer" },
    hsts: env.NODE_ENV === "production" ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });

  await app.register(cors, { origin: matchOrigin(corsOrigins), credentials: true } satisfies FastifyCorsOptions);

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? mintRequestId();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    /**
     * Failed authentication is itself a credential-guessing surface. The
     * normal budget is keyed on a *verified* user, so a flood of bad tokens
     * never spent any allowance at all. Count failures per source address
     * before returning the denial; the public budget is already sized for
     * anonymous login/TOTP probes.
     */
    const authFailure = async (): Promise<FastifyReply | null> => {
      const decision = await checkRateLimit(
        redis,
        `authfail:ip:${req.ip}`,
        req.ip,
        env.PUBLIC_RATE_LIMIT_MAX_REQUESTS,
        env.PUBLIC_RATE_LIMIT_WINDOW_MS,
        "gateway",
      );
      if (decision.allowed) return null;
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "too many failed authentications", decision.retryAfterMs);
    };
    // Probe endpoints must stay anonymous or a liveness probe gets a 401.
    if (path === "/v1/health" || path === "/health" || path === "/ready") return;
    if (isPublic(path)) {
      // Public paths need no JWT, but credential-bearing ones are still rate
      // limited per IP so password/TOTP guessing is not free (admin prompt §B.1).
      if (!RATE_LIMITED_PUBLIC_PATHS.has(path)) return;
      const decision = await checkRateLimit(redis, null, req.ip, env.PUBLIC_RATE_LIMIT_MAX_REQUESTS, env.PUBLIC_RATE_LIMIT_WINDOW_MS, "gateway");
      if (!decision.allowed) {
        reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
        return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "rate limit exceeded", decision.retryAfterMs);
      }
      return;
    }

    // Admin routes authenticate with the admin JWT (ADMIN_JWT_SECRET), never the
    // player access token, and are rate-limited per client IP (admin prompt §B.1).
    if (path.startsWith("/v1/admin/")) {
      if (!env.ADMIN_JWT_SECRET) {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "admin api not configured (ADMIN_JWT_SECRET unset)");
      }
      const token = extractBearer(req.headers.authorization);
      if (!token) return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
      const admin = verifyAdminJwt(token, env.ADMIN_JWT_SECRET);
      if (!admin.ok) return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid or expired admin token");

      const decision = await checkRateLimit(redis, `admin:ip:${req.ip}`, req.ip, env.ADMIN_RATE_LIMIT_MAX_REQUESTS, env.ADMIN_RATE_LIMIT_WINDOW_MS, "gateway");
      if (!decision.allowed) {
        reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
        return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "rate limit exceeded", decision.retryAfterMs);
      }

      req.gateway = {
        userId: admin.adminId,
        deviceId: null,
        role: admin.role,
        sessionId: null,
        requestId: String(req.headers["x-request-id"]),
      };
      return;
    }

    const token = extractBearer(req.headers.authorization);
    if (!token) return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
    const verified = verifyJwt(token, env.JWT_ACCESS_SECRET, strictAuth);
    if (!verified.ok) return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid or expired token");

    /**
     * A signed token is not a live session. Auth deletes `session:{sid}` when a
     * user logs out, is suspended or resets a password; without this check the
     * token kept working until expiry, so revocation took no effect at all.
     * Older hand-minted tokens have no sid; production tokens always do.
     */
    if (strictAuth && !verified.sessionId) {
      return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "token has no session");
    }
    if (verified.sessionId) {
      let sessionUser: string | null;
      try {
        sessionUser = await redis.get(`session:${verified.sessionId}`);
      } catch {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "session store unavailable");
      }
      if (sessionUser !== verified.userId) {
        return (await authFailure()) ?? deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "session revoked");
      }
    }

    /**
     * Money routes get their own, much smaller budget.
     *
     * The general budget is per user and sized for the highest-volume thing a player
     * does -- placing bets. Sharing it meant ordinary play consumed the same allowance
     * as withdrawing, so a player who played hard could rate-limit themselves out of
     * taking their own money out. And because the key is the user, anyone holding a
     * stolen token could spend the owner's entire allowance with a hundred junk requests
     * and lock them out of every authenticated route, withdrawals included. That is a
     * cheap denial of service against someone's access to their funds.
     *
     * The classification is reused from the responsible-gaming taxonomy rather than
     * written again here. A second, hand-maintained list of "money paths" would drift
     * from the list that decides whether a route is allowed to move money at all --
     * and a path that escapes the rate limit is exactly the path that would escape.
     */
    const action = classify(req.method, path);
    const movesMoney = action === "deposit" || action === "withdraw";
    const isGameplay = action === "play";
    /**
     * One counter per class, not one counter with three limits.
     *
     * Money already had its own key. Play did not: it shared the read key, so
     * the cost of a read was paid out of the gameplay budget. A client polling
     * `/v1/games/crash/current` once a second is 60 requests a minute by itself,
     * which exhausted the 60/min gameplay budget before a single bet -- the
     * first bet after a minute of normal polling was a 429. Reads, play and
     * money each get a budget that only their own traffic can spend.
     */
    const scopeKey = movesMoney
      ? `${verified.userId}:money`
      : isGameplay
        ? `${verified.userId}:play`
        : verified.userId;
    const max = movesMoney
      ? env.MONEY_RATE_LIMIT_MAX_REQUESTS
      : isGameplay
        ? env.GAMEPLAY_RATE_LIMIT_MAX_REQUESTS
        : env.RATE_LIMIT_MAX_REQUESTS;
    const windowMs = isGameplay ? env.GAMEPLAY_RATE_LIMIT_WINDOW_MS : env.RATE_LIMIT_WINDOW_MS;
    const decision = await checkRateLimit(redis, scopeKey, req.ip, max, windowMs, "gateway");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "rate limit exceeded", decision.retryAfterMs);
    }

    req.gateway = {
      userId: verified.userId,
      deviceId: verified.deviceId,
      role: verified.role,
      sessionId: verified.sessionId,
      requestId: String(req.headers["x-request-id"]),
    };

    // Responsible gaming enforcement.
    //
    // Here, at the single entry point, rather than in each service: a control
    // that one of eleven services forgot to check is not a control, and a service
    // added next year would inherit the enforcement for free.
    //
    // Fail CLOSED. If the responsible-gaming service is unreachable, a
    // real-money request is refused. The alternative -- serve anyway -- means a
    // dependency outage silently disables every player-protection control, which
    // is the failure mode that matters most here.
    // A deposit check without the amount can only compare prior deposits; the
    // RG service's `maxSingleDeposit` and projected-total rules need the value
    // being moved. Money crosses service boundaries as a string, so normalise a
    // numeric JSON field here (the RG schema validates it again).
    const rgBody = req.body as { amount?: unknown; stake?: unknown } | undefined;
    const candidate = rgBody?.amount ?? rgBody?.stake;
    const rgAmount =
      (action === "deposit" || action === "withdraw" || action === "play") &&
      (typeof candidate === "string" || typeof candidate === "number")
        ? String(candidate)
        : undefined;
    const rg = await (opts.responsibleGaming ?? checkResponsibleGaming)({
      redis,
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId: verified.userId,
      method: req.method,
      path,
      amount: rgAmount,
      // The session limit is measured from this login's start, not from the
      // refresh token's expiry; rotating a refresh must not reset the clock.
      sessionId: verified.sessionId ?? undefined,
    });
    if (!rg.allowed) {
      reply.header("x-rg-until", rg.until);
      return deny(reply, 403, rg.code ?? "BLOCKED", rg.message ?? "Blocked by a responsible gaming control.");
    }
  });

  const healthHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    let redisOk = true;
    try { await redis.ping(); } catch { redisOk = false; }
    return reply.code(200).send(success({ status: "ok", redis: redisOk ? "up" : "down" }, undefined));
  };
  // 02_API.md requires /health (liveness) and /ready on every service; the
  // deployment probes /health. Only /v1/health existed, so a correctly
  // configured liveness probe got a 404 and restarted a healthy gateway.
  app.get("/health", healthHandler);
  app.get("/ready", healthHandler);
  app.get("/v1/health", healthHandler);

  // Consolidated OpenAPI spec (REST DoD #4), assembled from the service specs.
  app.get("/docs", async (_req, reply) => {
    try {
      const spec = await consolidatedOpenApi();
      return reply.header("content-type", "application/json; charset=utf-8").code(200).send(spec);
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "OpenAPI spec unavailable");
    }
  });

  /**
   * Original-Aviator compatibility surface.
   *
   * These routes are deliberately explicit: the legacy client only calls four
   * history endpoints and its Socket.IO mount. They are public because that
   * client has no bearer token, but they are per-IP limited and carry no money
   * mutation -- the service token is injected here and never reaches the browser.
   */
  const aviatorRateLimit = async (req: { ip: string }, reply: FastifyReply): Promise<boolean> => {
    const decision = await checkRateLimit(
      redis,
      `aviator:api:ip:${req.ip}`,
      req.ip,
      env.RATE_LIMIT_MAX_REQUESTS,
      env.RATE_LIMIT_WINDOW_MS,
      "gateway",
    );
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      deny(reply, 429, ERROR_CODES.RATE_LIMITED, "rate limit exceeded", decision.retryAfterMs);
      return false;
    }
    return true;
  };

  const aviatorSocketHandler = async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    if (!(await aviatorRateLimit(req, reply))) return reply;
    if (!env.REALTIME_URL) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "realtime not configured");
    }
    const target = buildAviatorPollingUrl(env.REALTIME_URL, req.url as string);
    const headers: Record<string, string> = {
      "content-type": typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : "text/plain",
      "x-request-id": String(req.headers["x-request-id"] ?? ""),
    };
    const origin = req.headers.origin;
    if (typeof origin === "string") headers.origin = origin;
    const raw = req.body;
    const body = raw === undefined || raw === null
      ? undefined
      : typeof raw === "string"
        ? raw
        : Buffer.isBuffer(raw)
          ? raw.toString()
          : JSON.stringify(raw);
    try {
      const res = await socketProxy(target, { method: req.method, headers, body });
      reply.code(res.status);
      const contentType = res.headers.get("content-type");
      if (contentType) reply.header("content-type", contentType);
      const cacheControl = res.headers.get("cache-control");
      if (cacheControl) reply.header("cache-control", cacheControl);
      return reply.send(res.body);
    } catch {
      return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "realtime unreachable");
    }
  };

  app.all("/socket.io", aviatorSocketHandler);
  app.all("/socket.io/*", aviatorSocketHandler);

  app.all("/api/*", async (req, reply) => {
    if (!(await aviatorRateLimit(req, reply))) return reply;
    const path = req.url.split("?")[0] ?? req.url;
    const target = aviatorApiTarget(path, env.REALTIME_URL);
    if (!target) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "unknown Aviator compatibility route");
    try {
      const res = await proxy(target.url, {
        method: target.method,
        headers: {
          "content-type": "application/json",
          "x-service-token": env.SERVICE_TOKEN,
          "x-request-id": String(req.headers["x-request-id"] ?? ""),
          // The caller's display name is public (it appears in the feed), so it
          // can never authorise a per-player history read. The gateway's JWT
          // identity is the only acceptable lookup key for `my-info`.
          ...(req.gateway && path === "/api/my-info" ? { "x-user-id": req.gateway.userId } : {}),
        },
        body: target.method === "POST" ? JSON.stringify(req.body ?? {}) : undefined,
      });
      reply.code(res.status);
      const contentType = res.headers.get("content-type");
      if (contentType) reply.header("content-type", contentType);
      return reply.send(res.body);
    } catch {
      return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "realtime unreachable");
    }
  });

  app.all("/v1/*", async (req, reply) => {
    const requestedUrl = new URL(req.url, "http://gateway.invalid");
    const path = requestedUrl.pathname;
    if (path === "/v1/health") return;
    const [, , prefix] = path.split("/");
    const upstreamKey = prefix === "leaderboard" && HISTORY_LEADERBOARD_PATHS.has(path)
      ? "HISTORY_URL"
      : prefix && ROUTE_MAP[prefix];
    if (prefix && upstreamKey && env[upstreamKey]) {
      const upstream = env[upstreamKey];
      const isAdminPath = prefix === "admin";
      // A service whose upstream mount differs from its public prefix gets only
      // that prefix rewritten; identity headers, auth, rate limits and RG gates
      // below are identical for every route.
      const upstreamPath = UPSTREAM_PATH_PREFIX[prefix]
        ? `${UPSTREAM_PATH_PREFIX[prefix]}${path.slice(`/v1/${prefix}`.length)}`
        : path;
      const target = new URL(`${upstream}${upstreamPath}${requestedUrl.search}`);
      const headers: Record<string, string> = {
        // A bodyless POST (e.g. /v1/auth/logout) must not gain a JSON content
        // type here: Fastify rejects `content-type: application/json` with an
        // empty body, turning a valid logout into 400 at the upstream.
        ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}),
        "x-request-id": String(req.headers["x-request-id"] ?? ""),
        "authorization": req.headers.authorization ?? "",
        // Support/user-account actions re-enter the operator's TOTP at the
        // point of use. Dropping it here let the UI prompt but never step up.
        ...(req.headers["x-totp"] ? { "x-totp": String(req.headers["x-totp"]) } : {}),
      };
      /**
       * Balance-changing routes carry their replay key in the standard header.
       * The strict whitelist otherwise drops it, leaving services to fall back
       * to the legacy body field -- which a retry can change. Forward it
       * verbatim; the receiving service owns UUIDv4 validation and replay.
       */
      const idempotencyKey = req.headers["idempotency-key"];
      if (typeof idempotencyKey === "string" && idempotencyKey.length > 0) {
        headers["idempotency-key"] = idempotencyKey;
      }
      // Provider webhooks authenticate with an HMAC in these headers. The
      // normal strict whitelist must not drop them for the payment service's
      // signature check, or legitimate callbacks can never credit a deposit.
      if (path.startsWith("/v1/payments/webhook/")) {
        for (const name of ["x-signature", "x-provider-signature"]) {
          const value = req.headers[name];
          if (typeof value === "string") headers[name] = value;
        }
      }
      // Player identity headers are only meaningful for player-scoped upstreams;
      // admin-risk derives its own identity from the admin JWT and must receive
      // the bearer token untouched so its ip/user-agent binding check still holds.
      if (req.gateway && !isAdminPath) {
        headers["x-user-id"] = req.gateway.userId;
        headers["x-device-id"] = req.gateway.deviceId ?? "";
        // Auth's `/v1/auth/logout` revokes only this session when the id is
        // present; without it it fell back to revoking every session of the
        // player, so signing out one device signed out all of them.
        if (req.gateway.sessionId) headers["x-session-id"] = req.gateway.sessionId;
        // header name per OPENCODE_REST_API_MASTER_PROMPT.md §2 ("X-User-Role")
        headers["x-user-role"] = req.gateway.role;
      }
      // Downstream services need one canonical client address: admin-risk binds
      // admin sessions to it and records it in the hash-chained audit log, and
      // the player services log it for abuse tracking. Never forward the raw
      // client-supplied chain; the edge sets it, and we resolve it against the
      // trusted peers before handing it on.
      headers["x-forwarded-for"] = canonicalClientIp(
        req.headers as Record<string, unknown>,
        req.socket.remoteAddress ?? undefined,
        parseTrustedProxies(env.TRUSTED_PROXY_IPS),
      );
      const userAgent = req.headers["user-agent"];
      if (typeof userAgent === "string" && userAgent.length > 0) {
        headers["user-agent"] = userAgent;
      }
      // Webhook signatures cover the provider's exact bytes, so forward the
      // captured original instead of our re-serialisation of the parsed JSON.
      const isWebhook = path.startsWith("/v1/payments/webhook/");
      const body = isWebhook && req.rawBody !== undefined
        ? req.rawBody
        : req.body === undefined
          ? undefined
          : JSON.stringify(req.body);
      try {
        const res = await proxy(target.toString(), {
          method: req.method,
          headers,
          body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
        });
        // Forward the upstream body verbatim. Parsing and re-serialising it made
        // any non-JSON reply (an nginx error page, a plain-text 404) throw here
        // and turn the real upstream status into a misleading gateway 502.
        const text = await res.body;
        // Only end-to-end headers belong on the downstream response. Copying the
        // whole set also copies hop-by-hop framing (connection, transfer-encoding)
        // and a stale content-length from a body fetch has already decoded, which
        // produces invalid framing for strict clients.
        const safeHeaders: Record<string, string> = {};
        for (const name of [
          "content-type",
          "cache-control",
          "content-language",
          "etag",
          "last-modified",
          "location",
          "retry-after",
          "set-cookie",
        ]) {
          const value = res.headers.get(name);
          if (value !== null) safeHeaders[name] = value;
        }
        return reply.code(res.status).headers(safeHeaders).send(text);
      } catch {
        return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "upstream unreachable");
      }
    }
    return deny(reply, 404, ERROR_CODES.NOT_FOUND, "no route for " + path);
  });

  // ---- /ws upgrade proxy ----
  //
  // Registered on the raw server rather than as a route, because a WebSocket
  // connection never reaches Fastify's request handler: it is an HTTP 101 upgrade
  // that bypasses normal routing entirely.
  if (env.REALTIME_URL) {
    installUpgradeProxy(app.server, {
      env,
      verify: (token: string) => verifyJwt(token, env.JWT_ACCESS_SECRET, strictAuth),
      // A signed JWT is not a live socket session. REST already checks the sid
      // against `session:{sid}`; the upgrade path must do the same or a revoked
      // player can keep reconnecting with the same unexpired access token.
      sessionAlive: async (userId: string, sessionId: string | null) => {
        if (!sessionId) return !strictAuth;
        try {
          return (await redis.get(`session:${sessionId}`)) === userId;
        } catch {
          return false;
        }
      },
      log: app.log,
      // upgrades bypass the preHandler rate limiter entirely, so the socket path
      // needs its own budget
      rateLimit: socketUpgradeRateLimit(redis, env),
    });
  } else {
    app.log.warn("REALTIME_URL unset; /ws will not be proxied");
  }

  return app;
}
