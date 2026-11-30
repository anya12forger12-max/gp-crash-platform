import { z } from "zod";

/**
 * Realtime gateway env.
 *
 * The socket handshake is authenticated with the same access token the REST
 * gateway uses, so a socket session and a REST session are equally trusted --
 * there is no weaker second identity path into the platform.
 */
/** Parse the comma-separated CORS_ORIGIN into the array CORS middleware expects. */
export function realtimeCorsOrigins(value: string): string[] {
  return value.split(",").map((origin) => origin.trim()).filter(Boolean);
}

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
  /** Currency carried in `?v=1` snapshots and balance frames when Wallet cannot be read. */
  AVIATOR_CURRENCY: z.string().min(3).max(10).default("INR"),
  /** Bounded UI history for the legacy `history` / `my-info` frames. */
  AVIATOR_HISTORY_MAX: z.coerce.number().int().positive().max(1000).default(100),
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
   * Prompt 3 §12: session-time reminder delivered as a server frame on the
   * opt-in Aviator socket. Default is 15 minutes; the canonical dialect is
   * untouched so existing clients receive no new frame type.
   */
  AVIATOR_REALITY_CHECK_MS: z.coerce.number().int().positive().default(900_000),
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
  /** Prompt 1: the opt-in v1 dialect is closed after 45s of silence, not 60s. */
  AVIATOR_V1_STALE_SOCKET_MS: z.coerce.number().int().positive().default(45_000),
  /** Prompt 1: at most one chat message every 1-2s per player. */
  AVIATOR_CHAT_MIN_INTERVAL_MS: z.coerce.number().int().positive().default(1500),
  /**
   * Prompt 2 requires profanity filtering. The word list is a product policy,
   * so it is configured rather than invented in code; an empty list still
   * leaves the cadence and mute controls active.
   */
  AVIATOR_CHAT_BLOCKED_WORDS: z.string().default(""),
  /** Comma-separated player ids muted in v1 chat, isolated from the game engine. */
  AVIATOR_CHAT_MUTED_USERS: z.string().default(""),
  /** cap the public bet feed so a heavy round cannot grow unbounded memory */
  FEED_MAX: z.coerce.number().int().positive().max(500).default(200),
  /** spec: reject a bet payload above this without touching the game service */
  MAX_BET_AMOUNT: z.string().default("1000000"),
  /**
   * Browser origins allowed to use the credentialed HTTP/WebSocket CORS paths.
   * A wildcard is never valid here: both Fastify and Socket.io are registered
   * with `credentials: true`, and browsers reject `ACAO: *` with credentials.
   */
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
}).refine(
  (env) => !realtimeCorsOrigins(env.CORS_ORIGIN).includes("*"),
  {
    path: ["CORS_ORIGIN"],
    message: "CORS_ORIGIN must not contain * because realtime CORS uses credentials",
  },
);

export type RealtimeEnv = z.output<typeof realtimeEnvSchema>;

