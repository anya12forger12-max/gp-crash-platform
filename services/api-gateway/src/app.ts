import { registerErrorHandler, fetchWithTimeout } from "@gp/config";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "jsonwebtoken";
import type { Redis } from "ioredis";
import { installUpgradeProxy } from "./ws-proxy.js";
import { isTrustedProxyPeer } from "./trusted-proxies.js";
import { allowedOrigin, parseOrigins, type CorsConfig } from "./cors.js";
import { checkRateLimit } from "./ratelimit.js";
import { checkResponsibleGaming, classify } from "./responsible-gaming.js";
import type { GatewayEnv } from "./env.js";
import {
  ADMIN_TOKEN_ISSUER,
  ADMIN_TOKEN_TYPE,
  ERROR_CODES,
  LEGACY_VIEW_TOKEN_TYPE,
  isAdminRole,
  type AdminRole,
  type ApiErrorResponse,
  type ApiSuccessResponse,
} from "@gp/shared-types";

declare module "fastify" {
  interface FastifyRequest {
    gateway?: GatewayContext;
    /** Exact bytes of a webhook body, preserved for provider HMAC verification. */
    rawBody?: string;
  }
}

const PUBLIC_PATHS = new Set<string>([
  "/v1/auth/register",
  "/v1/auth/login",
  "/v1/auth/refresh",
  // Password recovery is public in the auth service; without these a locked-out
  // user cannot reach the routes that would let them back in.
  "/v1/auth/password/forgot",
  "/v1/auth/password/reset",
  "/v1/app/version",
  "/v1/payments/webhook/crypto",
  "/v1/payments/webhook/fiat",
  // The rules/RTP disclosure is pre-play information, not player data. A signed-in
  // client fetches it anonymously so a missing/expired token cannot hide the terms.
  "/v1/games/rules",
  // Admin login mints the admin JWT from email+password+TOTP (no bearer yet).
  "/v1/admin/auth/login",
  // The original Aviator frontend has no bearer token: it authenticates the
  // socket with `enterRoom` and sends the short-lived view token from its ack
  // as `x-legacy-token` on history calls. The route handler verifies that token.
  "/api/my-info",
  "/api/get-day-history",
  "/api/get-month-history",
  "/api/get-year-history",
  "/socket.io",
  "/socket.io/",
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
  // Password recovery accepts a login and triggers an OTP delivery. The auth
  // service's per-login cooldown still applies, but without a per-IP budget an
  // attacker can flood unrelated mailboxes/phones from one source (02_API.md).
  "/v1/auth/password/forgot",
  "/v1/auth/password/reset",
  "/v1/admin/auth/login",
  // Public, but cheap to bound per IP: this is a static disclosure with no
  // credentials, and a browser may open it on every crash screen.
  "/v1/games/rules",
]);

/**
 * 02_API.md §Gateway + OPENCODE_REST_API_MASTER_PROMPT.md §2 — route prefix →
 * upstream service. `/v1/user` (auth-owned profile/settings) and
 * `/v1/leaderboard` (history-owned) are distinct prefixes that both used to 404
 * because only the bare service name was mapped.
 */
const ROUTE_MAP: Record<string, keyof Pick<
  GatewayEnv,
  | "AUTH_URL" | "WALLET_URL" | "GAME_URL" | "REALTIME_URL"
  | "HISTORY_URL" | "PAYMENT_URL" | "VIP_URL" | "REFERRAL_URL"
  | "OTA_URL" | "ADMIN_RISK_URL" | "REWARDS_URL" | "TOURNAMENTS_URL"
  | "RESPONSIBLE_GAMING_URL" | "PROMOTIONS_URL"
>> = {
  auth: "AUTH_URL",
  // auth also owns the player profile/settings surface
  user: "AUTH_URL",
  wallet: "WALLET_URL",
  games: "GAME_URL",
  realtime: "REALTIME_URL",
  history: "HISTORY_URL",
  // leaderboard is served by the history service
  leaderboard: "HISTORY_URL",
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
  | { ok: true; userId: string; deviceId: string | null; role: string; sessionId: string }
  | { ok: false };

function verifyJwt(token: string, secret: string): VerifiedJwt {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      // A refresh token or any foreign token signed with the same secret must
      // not be accepted as an access token. Auth mints both types with one
      // configured secret pair, so checking the discriminator is the only thing
      // standing between a leaked refresh token and full API access.
      issuer: "gp-auth",
    });
    if (typeof decoded === "string" || typeof decoded.sub !== "string") {
      return { ok: false };
    }
    // The access/refresh discriminator is the second half of that boundary.
    if (decoded.type !== "access") return { ok: false };
    const userId = decoded.sub;
    const role = typeof decoded.role === "string" ? decoded.role : "player";
    const deviceId = typeof decoded.deviceId === "string" ? decoded.deviceId : null;
    // Every access token minted by auth carries sid. A token without it cannot
    // be revoked, so it is refused rather than accepted as immortal.
    const sessionId = decoded.sid;
    if (typeof sessionId !== "string" || sessionId.length === 0) return { ok: false };
    return { ok: true, userId, deviceId, role, sessionId };
  } catch {
    return { ok: false };
  }
}

/** Redis key auth uses to mark a session live; deletion means revoked. */
const sessionKey = (sid: string): string => `session:${sid}`;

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

type VerifiedLegacyViewToken =
  | { ok: true; userId: string; sessionId: string }
  | { ok: false };

/**
 * The legacy Aviator client cannot send a bearer, so realtime mints a scoped
 * 15-minute token after `enterRoom` verifies the player's session. Checking the
 * separate `type` here stops an ordinary access token (or a refresh token) from
 * being replayed on this public route; the `sub` becomes the *only* identity
 * used for the history query, never a name supplied by the caller. The `sid`
 * lets this route apply the same live-session revocation check as a bearer:
 * without it, a logged-out player's view token stayed useful for 15 minutes.
 */
function verifyLegacyViewToken(token: string, secret: string): VerifiedLegacyViewToken {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: "gp-auth" });
    if (
      typeof decoded === "string" ||
      decoded.type !== LEGACY_VIEW_TOKEN_TYPE ||
      typeof decoded.sub !== "string" ||
      decoded.sub.length === 0 ||
      typeof decoded.sid !== "string" ||
      decoded.sid.length === 0
    ) {
      return { ok: false };
    }
    return { ok: true, userId: decoded.sub, sessionId: decoded.sid };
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
  const corsOrigins = parseOrigins(env.CORS_ORIGIN, env.NODE_ENV === "production");
  const proxy = opts.proxy ?? defaultProxy;
  const socketProxy = opts.socketProxy ?? defaultSocketProxy;
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    genReqId: mintRequestId,
    // A single hop from an explicit allowlist, never "any client". The gateway
    // is fronted by one nginx peer which overwrites X-Forwarded-For; trusting
    // every peer at hop 0 let a directly reachable caller append that header
    // and choose an unthrottled address for admin and public rate limits.
    trustProxy: (address, hop) => hop === 0 && isTrustedProxyPeer(env.TRUSTED_PROXY_IPS, address),
  });
  registerErrorHandler(app);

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
    // A caller-supplied id is reflected, logged and forwarded, so constrain it
    // to a bounded charset: arbitrary values pollute logs and downstream
    // correlation. Invalid or absent ids are replaced with a fresh UUID.
    const inbound = req.headers["x-request-id"];
    const requestId =
      typeof inbound === "string" && inbound.length <= 64 && /^[A-Za-z0-9._:-]+$/.test(inbound)
        ? inbound
        : mintRequestId();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  // Capture the exact JSON bytes for webhook routes. A content-type parser
  // receives the raw body string before parsing, so the payment service's HMAC
  // verifier can use the provider's original bytes rather than our re-serialised
  // JSON (which changes whitespace, key order and Unicode escaping).
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    if (req.url?.startsWith("/v1/payments/webhook/")) req.rawBody = body as string;
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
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
      if (!token) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
      const admin = verifyAdminJwt(token, env.ADMIN_JWT_SECRET);
      if (!admin.ok) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid or expired admin token");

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
    if (!token) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
    const verified = verifyJwt(token, env.JWT_ACCESS_SECRET);
    if (!verified.ok) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid or expired token");

    /**
     * A signed token is not enough: logout, password reset and admin suspension
     * delete `session:<sid>` in auth. The live-session check is unconditional;
     * verifyJwt already refused sid-less tokens, so there is no immortal token
     * left to fall through it.
     */
    let live: string | null;
    try {
      live = await redis.get(sessionKey(verified.sessionId));
    } catch {
      // Redis is the authority on revocation; if it cannot be read the safe
      // answer is to refuse rather than let a logged-out token through.
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "session store unavailable");
    }
    if (live !== verified.userId) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "session revoked");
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
    const rgBody = req.body as { amount?: unknown } | undefined;
    const rgAmount =
      (action === "deposit" || action === "withdraw") &&
      rgBody &&
      (typeof rgBody.amount === "string" || typeof rgBody.amount === "number")
        ? String(rgBody.amount)
        : undefined;
    const rg = await (opts.responsibleGaming ?? checkResponsibleGaming)({
      redis,
      url: env.RESPONSIBLE_GAMING_URL,
      serviceToken: env.SERVICE_TOKEN,
      userId: verified.userId,
      method: req.method,
      path,
      amount: rgAmount,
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
  // Liveness stays shallow: a process stuck on a slow dependency should still
  // be restarted if it cannot respond at all. Readiness must be strict -- the
  // rate limiter and RG check both fail closed when Redis is down, so every
  // authenticated request would 429/403 and the instance must leave rotation.
  const readyHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    try {
      await redis.ping();
    } catch {
      return reply.code(503).send({ error: { code: "SERVICE_UNAVAILABLE", message: "redis unavailable" } });
    }
    return reply.code(200).send(success({ status: "ready", redis: "up" }, undefined));
  };
  // 02_API.md requires /health (liveness) and /ready on every service; the
  // deployment probes /health. Only /v1/health existed, so a correctly
  // configured liveness probe got a 404 and restarted a healthy gateway.
  app.get("/health", healthHandler);
  app.get("/ready", readyHandler);
  app.get("/v1/health", healthHandler);

  // Consolidated OpenAPI spec (REST DoD #4). Serves the gateway's own spec;
  // upstream specs live in each service's openapi.yaml and are linked here.
  app.get("/docs", async (_req, reply) => {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    try {
      const spec = await readFile(join(process.cwd(), "openapi.yaml"), "utf-8");
      reply.header("content-type", "application/yaml");
      return reply.code(200).send(spec);
    } catch {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "OpenAPI spec not found" } });
    }
  });

  /**
   * Original-Aviator compatibility surface.
   *
   * These routes are deliberately explicit: the legacy client only calls four
   * history endpoints and its Socket.IO mount. They stay out of the bearer flow
   * because that client has no login screen, but they are per-IP limited and
   * carry no money mutation. `/api/my-info` additionally requires the short-lived
   * view token minted after `enterRoom`; the service token is injected here and
   * never reaches the browser.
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

    /**
     * Scoped legacy history: the display name the original client sends is not
     * an identity. Only the token minted for an authenticated legacy socket is
     * trusted, and only its `sub` is sent upstream as `userId`.
     */
    let legacyUserId: string | null = null;
    if (path === "/api/my-info") {
      const raw = req.headers["x-legacy-token"];
      if (typeof raw !== "string" || raw.length === 0) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing legacy view token");
      }
      const verified = verifyLegacyViewToken(raw, env.JWT_ACCESS_SECRET);
      if (!verified.ok) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid or expired legacy view token");
      }
      // A view token is only as live as the session it was minted from: logout,
      // password reset and suspension delete `session:<sid>` in auth. Fail
      // closed if Redis cannot be read, exactly like the bearer path.
      let live: string | null;
      try {
        live = await redis.get(sessionKey(verified.sessionId));
      } catch {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "session store unavailable");
      }
      if (live !== verified.userId) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "session revoked");
      }
      legacyUserId = verified.userId;
    }

    try {
      const res = await proxy(target.url, {
        method: target.method,
        headers: {
          "content-type": "application/json",
          "x-service-token": env.SERVICE_TOKEN,
          "x-request-id": String(req.headers["x-request-id"] ?? ""),
        },
        body:
          target.method === "POST"
            ? JSON.stringify(legacyUserId !== null ? { userId: legacyUserId } : req.body ?? {})
            : undefined,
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
    // Classification needs the pathname, but the proxy target must keep the
    // full request target: cursors, periods, status filters and the OTA version
    // check all live in the query string. Using the stripped path here silently
    // made every paginated/filtered endpoint behave as if no filter was sent.
    const pathname = req.url.split("?")[0] ?? req.url;
    if (pathname === "/v1/health") return;
    const [, , prefix] = pathname.split("/");
    if (prefix && ROUTE_MAP[prefix] && env[ROUTE_MAP[prefix]]) {
      const upstream = env[ROUTE_MAP[prefix]];
      const isAdminPath = prefix === "admin";
      const target = new URL(`${upstream}${req.url}`);
      const headers: Record<string, string> = {
        "content-type": req.headers["content-type"] ?? "application/json",
        "x-request-id": String(req.headers["x-request-id"] ?? ""),
        "authorization": req.headers.authorization ?? "",
      };
      /**
       * REST prompt §1 / 02_API.md: balance-changing requests carry the
       * standard `Idempotency-Key` header. The gateway proxies a strict header
       * whitelist, so without this line the key never reached a service even
       * when the client sent it; the service fell back to a body field, which
       * is not the contract. Each service validates the value (UUIDv4) and
       * uses it for replay protection.
       */
      const idempotencyKey = req.headers["idempotency-key"];
      if (typeof idempotencyKey === "string" && idempotencyKey.length > 0) {
        headers["idempotency-key"] = idempotencyKey;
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
      // Downstream services need the real client address: admin-risk binds admin
      // sessions to it and records it in the hash-chained audit log. Forward the
      // address *this gateway resolved* (one trusted hop), never the client's
      // raw chain: passing it through would let a caller smuggle a chosen IP
      // into every service that trusts X-Forwarded-For behind us.
      headers["x-forwarded-for"] = req.ip;
      const userAgent = req.headers["user-agent"];
      if (typeof userAgent === "string" && userAgent.length > 0) {
        headers["user-agent"] = userAgent;
      }
      // Webhook bodies are forwarded byte-for-byte so the provider signature
      // survives the hop; every other route can use the parsed JSON.
      const body = req.rawBody !== undefined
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
    return deny(reply, 404, ERROR_CODES.NOT_FOUND, "no route for " + pathname);
  });

  // ---- /ws upgrade proxy ----
  //
  // Registered on the raw server rather than as a route, because a WebSocket
  // connection never reaches Fastify's request handler: it is an HTTP 101 upgrade
  // that bypasses normal routing entirely.
  if (env.REALTIME_URL) {
    installUpgradeProxy(app.server, {
      env,
      verify: (token: string) => verifyJwt(token, env.JWT_ACCESS_SECRET),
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
