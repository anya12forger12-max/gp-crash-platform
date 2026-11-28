import { z } from "zod";

/**
 * Realtime gateway env.
 *
 * The socket handshake is authenticated with the same access token the REST
 * gateway uses, so a socket session and a REST session are equally trusted --
 * there is no weaker second identity path into the platform.
 */
export const realtimeEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production", "staging"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3010),
  HOST: z.string().default("0.0.0.0"),
  REDIS_URL: z.string().min(1).url(),
  JWT_ACCESS_SECRET: z.string().min(16),
  SERVICE_TOKEN: z.string().min(16),
  GAME_URL: z.string().url().default("http://localhost:3003"),
  /**
   * Auth and Wallet are read-only dependencies of the Aviator compatibility
   * adapter: it resolves the `cert` token's user name and current balance for
   * the legacy `myInfo` frame. They are service-token calls, never a second
   * identity path -- the token is still verified locally first.
   */
  AUTH_URL: z.string().url().default("http://localhost:3001"),
  WALLET_URL: z.string().url().default("http://localhost:3002"),
  /** Legacy Aviator bet limits, advertised with the `getBetLimits` frame. */
  AVIATOR_MIN_BET: z.string().default("1"),
  AVIATOR_MAX_BET: z.string().default("1000"),
  /** Bounded UI history for the legacy `history` / `my-info` frames. */
  AVIATOR_HISTORY_MAX: z.coerce.number().int().positive().max(1000).default(100),
  /**
   * Bound the sockets that have connected as legacy Aviator clients but have not
   * yet sent `enterRoom`. They hold no rooms, but each one still costs a socket
   * and a handshake timer, so an unauthenticated client must not be able to
   * accumulate them without limit. The count is released on `enterRoom` or on
   * disconnect.
   */
  MAX_PENDING_LEGACY_SOCKETS: z.coerce.number().int().positive().default(500),
  /** Disconnect a pending legacy socket that has not authenticated by then. */
  LEGACY_HANDSHAKE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /**
   * The responsible-gaming service, consulted before a bet is accepted.
   *
   * The gateway holds this for HTTP traffic, but the web client places real bets over a
   * WebSocket, and that path never reaches the gateway's hook. Without it here, a
   * self-excluded account -- which the RG service's own invariant says must not be able
   * to "read, bet, deposit, or withdraw" -- could connect and keep betting through the
   * socket, with no loss limit, session limit or exclusion applied at all.
   *
   * Optional in the schema so a developer can boot the service without it, but the bet
   * path treats it as mandatory and fails closed: an unreachable control is not a
   * passing control.
   */
  RESPONSIBLE_GAMING_URL: z.string().url().optional(),
  /** spec: heartbeat/ping every 25s, disconnect stale sockets */
  HEARTBEAT_MS: z.coerce.number().int().positive().default(25_000),
  /**
   * How many client events one connection may send per window.
   *
   * The gateway limits *connections* per IP at the handshake, which bounds how many
   * sockets can exist but not what one of them does afterwards: `bet:place`,
   * `bet:cashout` and `bet:cancel` each drive a full round trip to the game service,
   * with database reads and a wallet call, so a single authenticated socket could
   * otherwise generate unbounded internal request rate from one permitted connection.
   *
   * The default is far above what a client sends -- a human places a handful of bets per
   * round -- so this is a ceiling on abuse rather than a throttle on play.
   */
  SOCKET_MAX_EVENTS_PER_WINDOW: z.coerce.number().int().positive().default(120),
  SOCKET_EVENTS_WINDOW_MS: z.coerce.number().int().positive().default(10_000),
  /** how long a socket may miss a heartbeat before it is force-disconnected */
  STALE_SOCKET_MS: z.coerce.number().int().positive().default(60_000),
  /** cap the public bet feed so a heavy round cannot grow unbounded memory */
  FEED_MAX: z.coerce.number().int().positive().max(500).default(200),
  /** spec: reject a bet payload above this without touching the game service */
  MAX_BET_AMOUNT: z.string().default("1000000"),
  // Same local defaults as the gateway. A wildcard with credentials is not a
  // valid browser configuration; parseOrigins() rejects it outright in prod.
  CORS_ORIGIN: z.string().default("https://localhost,http://localhost,http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type RealtimeEnv = z.output<typeof realtimeEnvSchema>;

/**
 * Same rule as the gateway: a wildcard origin with credentialed sockets is
 * either rejected by the browser or, for non-browser clients, an open door to
 * every site on the internet. Production must name its SPA origins explicitly.
 */
export function realtimeCorsOrigins(env: RealtimeEnv): string[] | "*" {
  const origins = env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean);
  if (env.NODE_ENV === "production" && (origins.length === 0 || origins.includes("*"))) {
    throw new Error("CORS_ORIGIN must be an explicit origin list in production");
  }
  if (origins.length === 0 || origins.includes("*")) return "*";
  return origins;
}
