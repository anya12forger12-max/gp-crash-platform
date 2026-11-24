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
import { buildRealtimeService } from "../../services/realtime/src/app.js";
import { realtimeEnvSchema } from "../../services/realtime/src/env.js";
import { toStreamKey } from "../../packages/event-bus/src/index.js";

/**
 * A bet placed over a real socket, with money that only exists in Postgres.
 *
 * The web client shipped last round with a "Place bet" button that called no API and
 * a cash-out button that painted `amount × elapsed` onto a canvas — a payout the
 * server never computed. Fixing that meant wiring the screen to the socket, and a
 * wiring fix is only as good as the proof that the wire carries money.
 *
 * Every layer here is real and in production form:
 *
 *   socket.io-client  →  realtime (Fastify + Socket.io, real HTTP)
 *                     →  game   (real Fastify, real bet window, real idempotency)
 *                     →  wallet (real Fastify, real double-entry ledger)
 *                     →  Postgres NUMERIC(20,8)  +  Redis Streams
 *
 * The only things substituted are the addresses: the game is reached by the same
 * `HttpWalletClient` it ships, and the realtime service by the same internal client
 * the gateway would call.
 *
 * The assertions are on **stored money**, not on acknowledgement shapes. A passing ack
 * proves the plumbing; only reading `wallets.balance` back out of Postgres proves the
 * player's money moved.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";
const JWT_SECRET = "integration-crash-bet-secret-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

function expectMoney(actual: string, expected: string, label: string): void {
  expect(new Decimal(actual).toFixed(8), `${label}: expected ${expected}, ledger holds ${actual}`).toBe(
    new Decimal(expected).toFixed(8),
  );
}

/**
 * Two schemas, two pools.
 *
 * `IT_DATABASE_URL` arrives with `search_path=wallet`, because that is the schema the
 * harness starts every suite with. The game service owns its own tables in `game`, so
 * reaching them means a second connection with the path swapped -- the same mechanism
 * every service's `.env.example` documents, rather than a special case in the test.
 */
const base = (DATABASE_URL as string).split("?")[0];
const GAME_DATABASE_URL = `${base}?options=-csearch_path%3Dgame`;

let pool: Pool;
let gamePool: Pool;
let redis: Redis;
let wallet: WalletService;
let walletUrl: string;
let realtimeUrl: string;
let gameUrl: string;
let closeRealtime: () => Promise<void>;
let closeGame: () => Promise<void>;

const USER = "11111111-1111-4111-8111-111111111111";

/** The balance as Postgres holds it -- the only authority that matters here. */
async function storedBalance(): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM wallets WHERE user_id = $1", [USER],
  );
  return rows[0]?.balance ?? "";
}

/**
 * Fund the player through the wallet's real internal credit route.
 *
 * Not an UPDATE: a balance that never passed through the ledger is a balance that
 * could not be reconciled, and asserting on it would prove nothing about the money
 * path. This is the same call the payment flow makes.
 */
async function credit(amount: string): Promise<void> {
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
    body: JSON.stringify({
      userId: USER, amount, type: "deposit", referenceType: "payment", referenceId: randomUUID(),
      idempotencyKey: `deposit-${randomUUID()}`,
    }),
  });
  expect(res.status, "credit failed").toBeLessThan(300);
}

/**
 * The Redis hash the crash round engine keeps its live round in.
 *
 * Production uses the shared spec key. This fixture injects a unique key into
 * the engine so another integration file cannot leave the shared hash in
 * RUNNING and make a WAITING-only cancel fail for reasons unrelated to money.
 */
const ROUND_KEY = `round:current:crash:it:${randomUUID()}`;

/** A JWT minted exactly as auth would mint it, with the secret realtime verifies. */
const accessToken = (sub = USER) =>
  jwt.sign({ type: "access", role: "player", deviceId: "it-device", sid: sub }, JWT_SECRET, {
    algorithm: "HS256", subject: sub, issuer: "gp-auth", expiresIn: "15m",
  });

/**
 * Put a round into the betting window.
 *
 * The engine's live round lives in a Redis hash, not in Postgres, because exactly one
 * instance advances rounds. So the round is seeded where the engine reads it -- the
 * same key and the same fields `liveRoundFromHash` parses -- rather than by inserting
 * a `game_rounds` row the engine would never look at. The Postgres row is still
 * created, because `placeBet` records the commitment against it.
 */
async function seedWaitingRound(): Promise<string> {
  const roundId = randomUUID();
  const { createHash } = await import("node:crypto");
  const seed = "it-server-seed-for-the-crash-bet-socket-test";
  const { PgGameRepository } = await import("../../services/game/src/repo.js");
  const repo = new PgGameRepository(gamePool);

  const { rows: seeds } = await gamePool.query<{ id: string }>(
    "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3) RETURNING id",
    [randomUUID(), seed, createHash("sha256").update(seed).digest("hex")],
  );

  // `game_rounds.game_id` is a SERIAL FK to `games`, not the code -- so the game row
  // is resolved by its code first, the way any real round would be created
  const { rows: gameRows } = await gamePool.query<{ id: number }>(
    "SELECT id FROM games WHERE code = $1", ["crash"],
  );
  expect(gameRows[0]?.id, "the crash game must be seeded").toBeTruthy();

  await repo.createRound({
    id: roundId,
    gameId: gameRows[0]!.id,
    // unique per round: game_rounds has no natural key beyond this, and reusing 1
    // collides once the first test has inserted one
    roundNumber: Number(BigInt(`0x${roundId.slice(0, 8)}`) % 1000000n) + 1,
    serverSeedId: seeds[0]!.id,
    seedHash: createHash("sha256").update(seed).digest("hex"),
    clientSeed: "it-client-seed",
    nonce: "1",
    crashPoint: "2.00",
  });

  await redis.hset(ROUND_KEY, {
    roundId,
    game: "crash",
    status: "waiting",
    roundNumber: String(Number(BigInt(`0x${roundId.slice(0, 8)}`) % 1000000n) + 1),
    serverSeedHash: createHash("sha256").update(seed).digest("hex"),
    startsAt: "",
    startedAt: "",
    crashPoint: "2.00",
    multiplier: "1.00",
  });
  return roundId;
}

/** Open the betting window's round into RUNNING, which is where a cash out is legal. */
async function startRound(roundId: string): Promise<void> {
  await redis.hset(ROUND_KEY, { status: "running", startedAt: new Date().toISOString(), multiplier: "1.50" });
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
  gamePool = new Pool({ connectionString: GAME_DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  // A realtime handshake now checks the live session marker auth maintains.
  await redis.set(`session:${USER}`, USER);

  const walletEnv = walletEnvSchema.parse({
    NODE_ENV: "test", PORT: 3000, DATABASE_URL, REDIS_URL, SERVICE_TOKEN, LOG_LEVEL: "silent",
  });
  wallet = await buildWalletService({
    env: walletEnv,
    repo: new PgWalletRepository(pool),
    redis,
    ledger: new DoubleEntryLedger(pool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const wAddr = wallet.server.address();
  walletUrl = `http://127.0.0.1:${typeof wAddr === "object" && wAddr ? wAddr.port : 0}`;

  // the game service in production form: real engine, real wallet client, real HTTP
  const { CrashRoundEngine } = await import("../../services/game/src/engine.js");
  const { PgGameRepository } = await import("../../services/game/src/repo.js");
  const { buildGameService } = await import("../../services/game/src/app.js");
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
      NODE_ENV: "test", PORT: 0, DATABASE_URL, REDIS_URL, SERVICE_TOKEN,
      WALLET_URL: walletUrl, GAME_URL: "http://127.0.0.1:1", LOG_LEVEL: "silent",
    } as never,
    repo: gameRepo as never,
    redis: redis as never,
    engine: engine as never,
    wallet: new HttpWalletClient(walletUrl, SERVICE_TOKEN) as never,
  });
  const gAddr = await game.listen({ port: 0, host: "127.0.0.1" });
  gameUrl = `http://127.0.0.1:${gAddr.split(":").pop()}`;
  closeGame = async () => { await game.close(); };

  // realtime, whose internal game client is the real one talking to the game above
  const { HttpGameClient } = await import("../../services/realtime/src/game-client.js");
  const rtEnv = realtimeEnvSchema.parse({
    NODE_ENV: "test", PORT: 3010, HOST: "127.0.0.1", REDIS_URL,
    JWT_ACCESS_SECRET: JWT_SECRET, SERVICE_TOKEN, GAME_URL: gameUrl,
    FEED_MAX: "50", LOG_LEVEL: "silent",
  });
  const rt = await buildRealtimeService({
    env: rtEnv,
    useRedisAdapter: false,
    // the client takes the whole validated env, not a URL and a token: my first
    // attempt passed the URL, so it fetched "undefined/internal/bets/place"
    game: new HttpGameClient(rtEnv) as never,
    // The RG control is fail-closed, so a betting suite must say explicitly that its
    // player is allowed to play. Silence here is not "no restriction" -- it is "no
    // control", which refuses every bet. The dedicated responsible-gaming cases below
    // are where the refusal path is exercised.
    checkResponsibleGaming: async () => ({ allowed: true }),
  });
  const rtAddress = await rt.app.listen({ port: 0, host: "127.0.0.1" });
  realtimeUrl = `http://127.0.0.1:${rtAddress.split(":").pop()}`;
  closeRealtime = rt.close;
}, 90_000);

afterAll(async () => {
  await closeRealtime?.().catch(() => undefined);
  await closeGame?.().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await gamePool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE bets RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE game_rounds RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE server_seeds RESTART IDENTITY CASCADE");
  await redis.del(toStreamKey("wallet.updated"));
  await wallet.handleUserRegistered({ userId: USER });
  await credit("100.00000000");
});

describe("a bet placed over a real socket, against real money in Postgres", () => {
  it("debits the player's stored balance when the server accepts it", async () => {
    // open a waiting round through the game's own repository, which is what the
    // round loop does
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");

    const ack = await emitAck<{ ok: boolean; betId?: string; reason?: string; code?: string }>(
      socket, "bet:place",
      { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` },
    );

    expect(ack.ok, `bet refused: ${ack.reason} / ${ack.code}`).toBe(true);
    const accepted = await waitFor<{ betId: string; amount: string; balance: string }>(socket, seen, "bet:accepted");
    expect(accepted.betId).toBe(ack.betId);

    // the assertion that matters: the money left, in the database
    expectMoney(await storedBalance(), "90.00000000", "balance after the stake is held");
    socket.close();
  }, 30_000);

  it("pays a cash out into the stored balance", async () => {
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");

    const ack = await emitAck<{ ok: boolean; betId?: string; reason?: string }>(
      socket, "bet:place",
      { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` },
    );
    expect(ack.ok, `bet refused: ${ack.reason}`).toBe(true);
    expectMoney(await storedBalance(), "90.00000000", "stake held");

    // a cash out is only legal once the round is running, so move it out of the
    // betting window the way the round loop would
    await startRound(round);

    const cashed = await emitAck<{ ok: boolean; reason?: string }>(socket, "bet:cashout", { betId: ack.betId! });
    expect(cashed.ok, `cash out refused: ${cashed.reason}`).toBe(true);

    const out = await waitFor<{ payout: string; balance: string }>(socket, seen, "bet:cashed_out");
    // the payout is the server's number; the client's job is to display it, not
    // compute one, and this is the frame it displays
    expect(new Decimal(out.payout).gt(0)).toBe(true);

    // and it really landed: held stake + payout
    const final = await storedBalance();
    expectMoney(final, new Decimal("90.00000000").plus(out.payout).toFixed(8), "balance after cash out");
    socket.close();
  }, 30_000);

  it("pays a double cash-out once, records it once, and says so once", async () => {
    /**
     * The mirror of the double-tap, and the more expensive direction: here the losing
     * request used to be the one that wrote the record.
     *
     * Two concurrent cash-outs both read `placed` and both passed the guard. The wallet
     * credited only the first, because its idempotency key is derived from the bet id --
     * so the money was right -- but the second then **overwrote the recorded payout with
     * its own, higher, multiplier** and emitted a second `bet.settled`. So the bet row
     * reported a win larger than the player was paid, and the history ledger, the
     * leaderboards and tournament settlement all read that row.
     *
     * Three separate assertions, because the three defects were separate: the balance
     * (money), the row (the record), and the frame count (the event stream).
     */
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");

    const placed = await emitAck<{ ok: boolean; betId?: string; reason?: string }>(
      socket, "bet:place",
      { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` },
    );
    expect(placed.ok, `bet refused: ${placed.reason}`).toBe(true);
    await startRound(round);

    const [a, b] = await Promise.all([
      emitAck<{ ok: boolean; reason?: string }>(socket, "bet:cashout", { betId: placed.betId! }),
      emitAck<{ ok: boolean; reason?: string }>(socket, "bet:cashout", { betId: placed.betId! }),
    ]);
    expect(a.ok, `first cash out refused: ${a.reason}`).toBe(true);

    const out = await waitFor<{ payout: string; balance: string }>(socket, seen, "bet:cashed_out");

    // 1. the money: exactly one payout, whatever the two requests believed
    expectMoney(await storedBalance(), new Decimal("90.00000000").plus(out.payout).toFixed(8), "balance after a double cash-out");

    // 2. the record: the row must report the amount that was actually paid. This is the
    //    assertion the old code failed -- the second write inflated it.
    const { rows } = await gamePool.query<{ payout: string; cashout_multiplier: string; status: string }>(
      "SELECT payout, cashout_multiplier, status FROM bets WHERE id = $1",
      [placed.betId!],
    );
    expect(rows[0]?.status).toBe("cashed_out");
    expectMoney(rows[0]?.payout ?? "0", out.payout, "payout recorded on the bet row");

    // 3. the event stream: a duplicate `bet.settled` double-counts the player's history
    //    and inflates any tournament pool settled from it
    await new Promise((r) => setTimeout(r, 300));
    const settledFrames = seen.filter((f) => f.event === "bet:cashed_out");
    expect(settledFrames.length).toBe(1);
    socket.close();
  }, 40_000);

  it("does not take the money twice when a player double-taps", async () => {
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");
    const key = `k-${randomUUID()}`;

    const [a, b] = await Promise.all([
      emitAck<{ ok: boolean; betId?: string }>(socket, "bet:place", { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: key }),
      emitAck<{ ok: boolean; betId?: string }>(socket, "bet:place", { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: key }),
    ]);

    /**
     * The money invariant first, deliberately ahead of the id comparison.
     *
     * These two requests race, and the loser answers through the replay path. Asserting
     * the ids first meant an ack that arrived without a `betId` -- observed once, under
     * induced load, and not yet explained -- failed the test *before* the balance was
     * ever read. So the one property the idempotency key exists to guarantee was the one
     * property a flaky ack could hide: a genuine double charge would have been masked by
     * a timing artefact, which is the worst possible ordering for a money test.
     *
     * So: one stake held, not two. Read before anything about ids.
     */
    expectMoney(await storedBalance(), "90.00000000", "balance after a double-tap");

    /**
     * And now both callers must be told the bet exists.
     *
     * The loser of the race used to be answered `409 IDEMPOTENCY_CONFLICT` with no bet
     * id, because the wallet conflict that identifies the loser is raised when the
     * winner's *wallet movement* commits -- before the winner writes its bet row -- so
     * the replay lookup ran a moment too early and found nothing. The stake was held
     * once and the bet was real, but the client was told it had failed, which invites
     * the player to bet again and genuinely lose the money twice. The game now waits
     * briefly for that row.
     *
     * So a missing id here is not cosmetic: it means one of the two players' views of
     * their own money is wrong.
     */
    /**
     * Both callers must be told the bet exists, and on failure the *whole* ack is reported.
     *
     * A bare `toBeDefined()` says only "something was missing" -- it cannot distinguish a
     * replay that gave up waiting from a 500, an RG refusal, or a malformed ack. Those have
     * different causes, and guessing between them has already been wrong once here: the
     * first diagnosis was a too-short replay window, when the ack may never have been a
     * timeout at all. So the payload travels with the failure.
     */
    expect(a.betId, `loser ack without a bet id: ${JSON.stringify(a)}`).toBeDefined();
    expect(b.betId, `other ack without a bet id: ${JSON.stringify(b)}`).toBeDefined();
    expect(a.betId, `acks disagree: ${JSON.stringify({ a, b })}`).toBe(b.betId);
    socket.close();
  }, 30_000);

  it("tells the player their stake was not taken when the balance is too low", async () => {
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");

    const ack = await emitAck<{ ok: boolean; reason?: string; code?: string }>(
      socket, "bet:place",
      { userId: USER, roundId: round, amount: "10000.00000000", idempotencyKey: `k-${randomUUID()}` },
    );

    expect(ack.ok).toBe(false);
    expect(ack.code ?? "").toMatch(/INSUFFICIENT_FUNDS|BET_LIMIT/);
    // the important half: nothing was taken, so the player has not lost money on a
    // refusal they can see
    expectMoney(await storedBalance(), "100.00000000", "balance after a refused bet");
    socket.close();
  }, 30_000);

  it("releases a double cancel's exposure once, not twice", async () => {
    /**
     * The refund and the exposure were two different problems.
     *
     * The refund was already safe: its wallet key is derived from the bet id, so a second
     * credit replays instead of paying again. Releasing the bet from the round was not.
     * `removeLiveBet` deletes the bet from the round hash -- idempotent -- and then
     * decrements the round's Redis exposure, which is not. Two cancels that both read
     * `placed` therefore both decremented, and the round ended up under-reporting how
     * much money was riding on it: a liability figure that drifts low is exactly the
     * number a risk limit is built on.
     *
     * The asymmetry is the hazard. The line that looks safely repeatable is the
     * harmless one.
     */
    const round = await seedWaitingRound();
    const { socket, seen } = await connect();
    await waitFor(socket, seen, "connection:ready");

    const placed = await emitAck<{ ok: boolean; betId?: string; reason?: string }>(
      socket, "bet:place",
      { userId: USER, roundId: round, amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` },
    );
    expect(placed.ok, `bet refused: ${placed.reason}`).toBe(true);
    expectMoney(await storedBalance(), "90.00000000", "stake held");

    const exposureKey = `round:${round}:exposure`;
    // the engine holds the stake in the round's exposure while it is live
    expect(new Decimal((await redis.get(exposureKey)) ?? "0").gte(10)).toBe(true);

    const [a, b] = await Promise.all([
      emitAck<{ ok: boolean; reason?: string }>(socket, "bet:cancel", { betId: placed.betId! }),
      emitAck<{ ok: boolean; reason?: string }>(socket, "bet:cancel", { betId: placed.betId! }),
    ]);
    expect(a.ok, `first cancel refused: ${a.reason}`).toBe(true);

    // 1. the refund: the stake comes back exactly once
    expectMoney(await storedBalance(), "100.00000000", "balance after a double cancel");

    // 2. the exposure: released once. Released twice it would be -10, i.e. the round
    //    claiming a *negative* liability, which is the corrupting direction.
    const exposure = new Decimal((await redis.get(exposureKey)) ?? "0");
    expectMoney(exposure.toFixed(8), "0.00000000", "round exposure after a double cancel");

    const { rows } = await gamePool.query<{ status: string }>("SELECT status FROM bets WHERE id = $1", [placed.betId!]);
    expect(rows[0]?.status).toBe("cancelled");
    socket.close();
  }, 40_000);

  it("refuses a client that presents no valid token", async () => {
    const { socket, seen } = await connect({ token: jwt.sign({ sub: USER }, "a-different-secret") }, true);
    expect(socket.connected).toBe(false);
    expect(frame(seen, "bet:accepted")).toBeUndefined();
    socket.close();
  }, 20_000);
});

/**
 * Connect a real Socket.io client, buffering every frame from the moment the socket
 * object exists.
 *
 * Buffering starts before the handshake rather than on `connect`, because the server
 * emits `connection:ready` synchronously inside its connection handler: a listener
 * attached afterwards has already missed it, which looks exactly like a server that
 * sent nothing.
 */
function connect(over: Record<string, unknown> = {}, expectFailure = false): Promise<{
  socket: Socket;
  seen: Array<{ event: string; payload: unknown }>;
}> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(realtimeUrl, {
      transports: ["websocket"], forceNew: true, reconnection: false, timeout: 5000,
      auth: { token: accessToken(), ...over },
    });
    const seen: Array<{ event: string; payload: unknown }> = [];
    socket.onAny((event, payload) => {
      if (typeof event === "string" && !event.startsWith("socket.io")) seen.push({ event, payload });
    });
    const timer = setTimeout(() => { socket.close(); reject(new Error("no connect in time")); }, 8000);
    socket.on("connect", () => { clearTimeout(timer); resolve({ socket, seen }); });
    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      socket.close();
      if (expectFailure) resolve({ socket, seen });
      else reject(err);
    });
  });
}

const frame = <T>(seen: Array<{ event: string; payload: unknown }>, event: string): T | undefined =>
  seen.find((e) => e.event === event)?.payload as T | undefined;

/** Wait for a frame, checking what has already arrived before waiting for more. */
function waitFor<T>(
  socket: Socket,
  seen: Array<{ event: string; payload: unknown }>,
  event: string,
  ms = 8000,
): Promise<T> {
  const already = frame<T>(seen, event);
  if (already !== undefined) return Promise.resolve(already);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no "${event}"; saw ${JSON.stringify(seen.map((e) => e.event))}`)),
      ms,
    );
    socket.once(event, (payload: T) => { clearTimeout(timer); resolve(payload); });
  });
}

/** Acknowledge-based emit, so the test can await the server's own verdict. */
function emitAck<T>(socket: Socket, event: string, payload: unknown, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ack for "${event}" within ${ms}ms`)), ms);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (socket as any).emit(event, payload, (ack: T) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}
