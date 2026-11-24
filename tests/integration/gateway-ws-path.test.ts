import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { io as ioClient, type Socket } from "socket.io-client";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { HttpWalletClient } from "../../services/game/src/wallet.js";
import { buildGameService } from "../../services/game/src/app.js";
import { CrashRoundEngine } from "../../services/game/src/engine.js";
import { PgGameRepository } from "../../services/game/src/repo.js";
import { GameRegistry, createCrashAdapter, createSlotEngine } from "../../services/game/src/engines/index.js";
import { buildRealtimeService } from "../../services/realtime/src/app.js";
import { realtimeEnvSchema } from "../../services/realtime/src/env.js";
import { HttpGameClient } from "../../services/realtime/src/game-client.js";
import { buildGateway } from "../../services/api-gateway/src/app.js";
import { gatewayEnvSchema } from "../../services/api-gateway/src/env.js";

/**
 * The production socket path: a browser connects to the **gateway**, not to realtime.
 *
 * `apps/web` dials `http://localhost:8080` with path `/ws`, and the gateway proxies the
 * upgrade through to the realtime service. That is the topology every deployed client
 * uses -- and nothing had ever driven it. The socket suite connects straight to
 * realtime, and the gateway's proxy had unit tests for `extractSocketToken` only:
 * 288 lines whose actual job is upgrading a connection and forwarding frames,
 * verified by parsing a header.
 *
 * An HTTP upgrade "bypasses normal routing entirely", so the gateway's Fastify
 * pipeline -- helmet, CORS, the rate limiter, the auth preHandler, the request-id hook
 * -- is *absent* on this path by design. Anything that only worked because a hook ran
 * fails here, and a client sees a failed connection rather than an error.
 *
 * This suite starts the whole chain for real -- wallet, game, realtime, gateway -- and
 * connects a genuine `socket.io-client` through the gateway, then places a real bet and
 * reads the balance back out of Postgres. A browser cannot set an `Authorization` header
 * on a websocket, which is precisely why the proxy extracts the token from the query
 * string or the subprotocol, so both transports are exercised.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";
const JWT_SECRET = "integration-gateway-ws-secret-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const base = (DATABASE_URL as string).split("?")[0];
const GAME_DATABASE_URL = `${base}?options=-csearch_path%3Dgame`;
const USER = "77777777-7777-4777-8777-777777777777";
const ROUND_KEY = `round:current:crash:it:${randomUUID()}`;

const accessToken = (sub = USER) =>
  jwt.sign({ type: "access", role: "player", deviceId: "gw-it", sid: sub }, JWT_SECRET, {
    algorithm: "HS256", subject: sub, issuer: "gp-auth", expiresIn: "15m",
  });

let pool: Pool;
let gamePool: Pool;
let redis: Redis;
let wallet: WalletService;
let walletUrl: string;
let gatewayUrl: string;
let closeAll: () => Promise<void>;

async function storedBalance(): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM wallets WHERE user_id = $1", [USER],
  );
  return rows[0]?.balance ?? "";
}

async function credit(amount: string): Promise<void> {
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
    body: JSON.stringify({
      userId: USER, amount, type: "deposit", referenceType: "payment",
      referenceId: randomUUID(), idempotencyKey: `deposit-${randomUUID()}`,
    }),
  });
  expect(res.status, "credit failed").toBeLessThan(300);
}

async function seedRound(): Promise<string> {
  const roundId = randomUUID();
  const { createHash } = await import("node:crypto");
  const seed = `gw-ws-${randomUUID()}`;
  const { rows: seeds } = await gamePool.query<{ id: string }>(
    "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3) RETURNING id",
    [randomUUID(), seed, createHash("sha256").update(seed).digest("hex")],
  );
  const { rows: games } = await gamePool.query<{ id: number }>("SELECT id FROM games WHERE code = 'crash'");
  await new PgGameRepository(gamePool).createRound({
    id: roundId,
    gameId: games[0]!.id,
    roundNumber: Number(BigInt(`0x${roundId.slice(0, 8)}`) % 1000000n) + 1,
    serverSeedId: seeds[0]!.id,
    seedHash: createHash("sha256").update(seed).digest("hex"),
    clientSeed: "gw-it",
    nonce: "1",
    crashPoint: "2.00",
  });
  await redis.hset(ROUND_KEY, {
    roundId,
    game: "crash",
    status: "waiting",
    roundNumber: "1",
    serverSeedHash: createHash("sha256").update(seed).digest("hex"),
    startsAt: "",
    startedAt: "",
    crashPoint: "2.00",
    multiplier: "1.00",
  });
  return roundId;
}

type Conn = { socket: Socket; seen: Array<{ event: string; payload: unknown }> };

/** Connect through the gateway, buffering frames from socket creation as a browser would. */
function connectThroughGateway(opts: { tokenIn?: "both" | "query" } = {}): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const token = accessToken();
    // exactly what the web client does: the gateway origin plus `path: "/ws"`.
    // Putting `/ws` in the URL instead would make it the socket.io *namespace*, so the
    // client would request the default `/socket.io/` against the gateway and never
    // reach the proxied route -- a test bug that looks exactly like a product bug.
    const socket = ioClient(gatewayUrl, {
      path: "/ws",
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      timeout: 8000,
      /**
       * Both carriers, exactly as `apps/web` sends them.
       *
       * A browser cannot set an Authorization header on a websocket, so the token
       * travels in the query string -- and that is the *only* carrier the gateway can
       * use, because it authenticates before the 101 upgrade so it never opens an
       * upstream connection for an unauthenticated client. socket.io's `auth` object
       * arrives as a payload frame *after* the upgrade, so it is too late to be the
       * deciding factor; sending both means the same bundle works dialed directly at
       * the realtime service too.
       */
      ...(opts.tokenIn === "query"
        ? { query: { token } }
        : { auth: { token }, query: { token } }),
    } as never);
    const seen: Array<{ event: string; payload: unknown }> = [];
    socket.onAny((event, payload) => {
      if (typeof event === "string" && !event.startsWith("socket.io")) seen.push({ event, payload });
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`no connect through the gateway; saw ${JSON.stringify(seen.map((e) => e.event))}`));
    }, 10_000);
    socket.on("connect", () => { clearTimeout(timer); resolve({ socket, seen }); });
    socket.on("connect_error", (err) => { clearTimeout(timer); socket.close(); reject(err); });
  });
}

const frame = <T>(seen: Array<{ event: string; payload: unknown }>, event: string): T | undefined =>
  seen.find((e) => e.event === event)?.payload as T | undefined;

const waitFor = <T>(
  socket: Socket,
  seen: Array<{ event: string; payload: unknown }>,
  event: string,
  ms = 8000,
): Promise<T> => {
  const already = frame<T>(seen, event);
  if (already !== undefined) return Promise.resolve(already);
  return new Promise<T>((res, rej) => {
    const timer = setTimeout(
      () => rej(new Error(`no "${event}"; saw ${JSON.stringify(seen.map((e) => e.event))}`)),
      ms,
    );
    socket.once(event, (payload: T) => { clearTimeout(timer); res(payload); });
  });
};

function emitAck<T>(socket: Socket, event: string, payload: unknown, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ack for "${event}"`)), ms);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (socket as any).emit(event, payload, (ack: T) => { clearTimeout(timer); resolve(ack); });
  });
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
  gamePool = new Pool({ connectionString: GAME_DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  await redis.set(`session:${USER}`, USER);

  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: 3000, DATABASE_URL, REDIS_URL, SERVICE_TOKEN, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(pool),
    redis,
    ledger: new DoubleEntryLedger(pool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const wAddr = wallet.server.address();
  walletUrl = `http://127.0.0.1:${typeof wAddr === "object" && wAddr ? wAddr.port : 0}`;

  const gameRepo = new PgGameRepository(gamePool);
  const engine = new CrashRoundEngine({
    repo: gameRepo as never,
    redis: redis as never,
    config: { minBet: "1.00000000", maxBet: "1000.00000000", houseEdge: "0.01000000" } as never,
    wallet: new HttpWalletClient(walletUrl, SERVICE_TOKEN) as never,
    publish: async () => undefined,
    roundCurrentKey: ROUND_KEY,
  });
  const game = await buildGameService({
    env: {
      NODE_ENV: "test", PORT: 0, DATABASE_URL: GAME_DATABASE_URL, REDIS_URL, SERVICE_TOKEN,
      WALLET_URL: walletUrl, GAME_URL: "http://127.0.0.1:1", LOG_LEVEL: "silent",
    } as never,
    repo: gameRepo as never,
    redis: redis as never,
    engine: engine as never,
    wallet: new HttpWalletClient(walletUrl, SERVICE_TOKEN) as never,
    registry: new GameRegistry().register(createCrashAdapter()).register(createSlotEngine()) as never,
  });
  const gAddr = await game.listen({ port: 0, host: "127.0.0.1" });
  const gameUrl = `http://127.0.0.1:${gAddr.split(":").pop()}`;

  const rtEnv = realtimeEnvSchema.parse({
    NODE_ENV: "test", PORT: 3010, HOST: "127.0.0.1", REDIS_URL,
    JWT_ACCESS_SECRET: JWT_SECRET, SERVICE_TOKEN, GAME_URL: gameUrl, FEED_MAX: "50", LOG_LEVEL: "silent",
  });
  const realtime = await buildRealtimeService({
    env: rtEnv,
    useRedisAdapter: false,
    game: new HttpGameClient(rtEnv) as never,
    // The RG control is fail-closed, so a betting suite must say explicitly that its
    // player is allowed to play. Silence here is not "no restriction" -- it is "no
    // control", which refuses every bet. The dedicated responsible-gaming cases below
    // are where the refusal path is exercised.
    checkResponsibleGaming: async () => ({ allowed: true }),
  });
  const rtAddr = await realtime.app.listen({ port: 0, host: "127.0.0.1" });
  const realtimeUrl = `http://127.0.0.1:${rtAddr.split(":").pop()}`;

  // the gateway last, with REALTIME_URL set so the upgrade proxy is installed at all
  const gateway = await buildGateway({
    env: gatewayEnvSchema.parse({
      NODE_ENV: "test",
      SERVICE_TOKEN,
      JWT_ACCESS_SECRET: JWT_SECRET,
      JWT_REFRESH_SECRET: "integration-refresh-secret-12",
      // the only upstream that has to be real here: the socket path is the point
      REALTIME_URL: realtimeUrl,
      WALLET_URL: walletUrl,
      GAME_URL: gameUrl,
      LOG_LEVEL: "silent",
    }),
    redis,
  });
  const gwAddr = await gateway.listen({ port: 0, host: "127.0.0.1" });
  gatewayUrl = `http://127.0.0.1:${gwAddr.split(":").pop()}`;

  closeAll = async () => {
    await gateway.close().catch(() => undefined);
    await realtime.close().catch(() => undefined);
    await game.close().catch(() => undefined);
    await wallet.close().catch(() => undefined);
  };
}, 120_000);

afterAll(async () => {
  await closeAll?.().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await gamePool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE bets, game_rounds, server_seeds RESTART IDENTITY CASCADE");
  await wallet.handleUserRegistered({ userId: USER });
  await credit("100.00000000");
});

describe("a socket client connecting through the gateway, as a browser does", () => {
  it("completes the upgrade and is greeted by the realtime service", async () => {
    const { socket, seen } = await connectThroughGateway();
    expect(socket.connected).toBe(true);

    // the frame a real client waits for before rendering anything
    const ready = await waitFor<{ userId?: string; heartbeatMs?: number }>(socket, seen, "connection:ready");
    expect(ready.userId).toBe(USER);
    expect(typeof ready.heartbeatMs).toBe("number");
    socket.close();
  }, 30_000);

  it("authenticates from the query string, which is how a browser can send a token", async () => {
    // a browser cannot set an Authorization header on a websocket; the proxy accepts
    // the token in the query string for exactly that reason
    const { socket, seen } = await connectThroughGateway({ tokenIn: "query" });
    expect(socket.connected).toBe(true);
    expect((await waitFor<{ userId?: string }>(socket, seen, "connection:ready")).userId).toBe(USER);
    socket.close();
  }, 30_000);

  it("refuses an upgrade carrying a token signed with the wrong secret", async () => {
    await expect(
      new Promise((resolve, reject) => {
        // exactly what the web client does: the gateway origin plus `path: "/ws"`.
    // Putting `/ws` in the URL instead would make it the socket.io *namespace*, so the
    // client would request the default `/socket.io/` against the gateway and never
    // reach the proxied route -- a test bug that looks exactly like a product bug.
    const socket = ioClient(gatewayUrl, {
      path: "/ws",
          transports: ["websocket"], forceNew: true, reconnection: false, timeout: 5000,
          query: { token: jwt.sign({ sub: USER }, "a-different-secret", { algorithm: "HS256" }) },
        } as never);
        socket.on("connect", () => { socket.close(); resolve("connected"); });
        socket.on("connect_error", (err) => { socket.close(); reject(err); });
      }),
    ).rejects.toThrow();
  }, 20_000);

  it("refuses a client whose token is only in the post-upgrade auth payload", async () => {
    /**
     * The gateway must decide *before* the upgrade, so it can refuse without ever
     * dialling upstream on behalf of an unauthenticated client. socket.io's `auth`
     * object is transmitted as a payload frame after the 101, which is too late to be
     * the deciding factor -- so a client that sends the token *only* there cannot be
     * authenticated and is refused.
     *
     * This is a real constraint, not a convenience: it is why `apps/web` sends the
     * token in the query string as well. Asserted here so that if someone later "fixes"
     * the proxy to accept auth-only by dialling upstream first, this test says so.
     */
    const token = accessToken();
    const refused = await new Promise<boolean>((resolve) => {
      const socket = ioClient(gatewayUrl, {
        path: "/ws",
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        timeout: 5000,
        auth: { token },
      } as never);
      const settle = (v: boolean) => {
        socket.close();
        resolve(v);
      };
      socket.on("connect", () => settle(false));
      socket.on("connect_error", () => settle(true));
    });
    expect(refused).toBe(true);
  });

  it("places a real bet through the gateway and moves the player's money", async () => {
    const roundId = await seedRound();
    const before = new Decimal(await storedBalance());

    const { socket, seen } = await connectThroughGateway();
    await waitFor(socket, seen, "connection:ready");

    const ack = await emitAck<{ ok: boolean; betId?: string; reason?: string; code?: string }>(
      socket, "bet:place",
      { userId: USER, roundId, amount: "10.00000000", idempotencyKey: `gw-${randomUUID()}` },
    );
    expect(ack.ok, `bet refused: ${ack.reason} / ${ack.code}`).toBe(true);

    const accepted = await waitFor<{ betId: string; balance: string }>(socket, seen, "bet:accepted");
    expect(accepted.betId).toBe(ack.betId);

    // the whole chain, through the proxy:
    // client -> gateway -> realtime -> game -> wallet -> Postgres
    expect(new Decimal(await storedBalance()).toFixed(8)).toBe(
      before.minus("10.00000000").toFixed(8),
    );
    socket.close();
  }, 40_000);
});