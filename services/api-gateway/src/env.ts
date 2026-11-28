import { z } from "zod";
import { baseEnvSchema } from "@gp/config";

/**
 * Gateway env = baseEnvSchema (JWT secrets, SERVICE_TOKEN, CORS_ORIGIN,
 * DATABASE_URL, REDIS_URL, LOG_LEVEL, NODE_ENV, base service URLs) plus the
 * the upstream URLs the gateway routes to that the base schema doesn't carry
 * (REALTIME_URL, VIP_URL, REFERRAL_URL, OTA_URL, REWARDS_URL, TOURNAMENTS_URL,
 * PROMOTIONS_URL) and the rate-limit knobs.
 */
export const gatewayEnvSchema = baseEnvSchema.extend({
  /**
   * The upstream path the realtime service actually serves.
   *
   * The gateway's *public* socket path is `/ws` -- that is what the web client dials
   * and what this service exposes -- and it is translated to Socket.IO's default
   * `/socket.io/` on the way upstream.
   *
   * They have to differ deliberately rather than by accident. `/ws` is the gateway's
   * contract with clients, and it owns that translation exactly as it owns path
   * translation for every HTTP route; the realtime service's own mount point is an
   * internal detail behind it. When the two were left to agree implicitly, the whole
   * chain aimed at `/ws`, realtime answered nothing there, and **no deployed browser
   * client could connect** -- while the socket suite passed, because it dialled the
   * realtime service directly and the default path happened to match.
   */
  REALTIME_SOCKET_PATH: z.string().default("/socket.io/"),
  REALTIME_URL: z.string().url().optional(),
  /**
   * Peers whose X-Real-IP / X-Forwarded-For headers may be trusted for the
   * WebSocket upgrade limiter. The upgrade path bypasses Fastify, so its
   * `trustProxy` setting does not apply here; without an explicit allowlist a
   * directly reachable gateway would let a client rotate those headers and get
   * a fresh connection budget on every attempt.
   */
  // Loopback for local tooling, plus the Docker bridge CIDR nginx actually
  // connects from. CIDR entries are matched against the immediate peer only,
  // so a direct caller still cannot use X-Forwarded-For to choose its IP.
  TRUSTED_PROXY_IPS: z.string().default("127.0.0.1,::1,::ffff:127.0.0.1,172.16.0.0/12"),
  /**
   * Responsible gaming service. REQUIRED in production.
   *
   * The gateway is the enforcement point for exclusions, age attestation and
   * limits precisely because a check a new service can forget is not a control.
   * Optional only so the gateway can boot for local work; the hook below refuses
   * to serve a player request when it is unset in production.
   */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  VIP_URL: z.string().url().optional(),
  REFERRAL_URL: z.string().url().optional(),
  OTA_URL: z.string().url().optional(),
  REWARDS_URL: z.string().url().optional(),
  TOURNAMENTS_URL: z.string().url().optional(),
  PROMOTIONS_URL: z.string().url().optional(),

  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  /**
   * Budget for routes that move money, deliberately much smaller than the general one.
   *
   * The general budget is per user and shared by every authenticated route, so it is set
   * for the highest-volume thing a player does -- placing bets. The consequence is that
   * ordinary play consumes the same allowance as withdrawing: a player who plays hard
   * can rate-limit themselves out of taking their own money out. Worse, the budget is
   * keyed on the user, so anyone holding a stolen token can spend the owner's whole
   * allowance with 120 junk requests and lock them out of every authenticated route,
   * withdrawals included.
   *
   * Splitting the money routes into their own, much smaller budget means bulk traffic
   * cannot exhaust access to funds. It is keyed per user like the rest, because the point
   * is to bound *one account's* money movement, not to make the limit per-IP and therefore
   * trivially spread across addresses.
   */
  MONEY_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(10),
  GAMEPLAY_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(60),
  GAMEPLAY_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // OPENCODE_ADMIN_FINANCIAL_SECURITY_PROMPT.md §B.1: admin endpoints are
  // rate limited per client IP, on a budget separate from player traffic.
  ADMIN_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  ADMIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // §B.1: public credential endpoints get a much tighter per-IP budget than
  // authenticated traffic, so password/TOTP guessing is not rate-free.
  PUBLIC_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(10),
  PUBLIC_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
});

export type GatewayEnv = z.output<typeof gatewayEnvSchema>;