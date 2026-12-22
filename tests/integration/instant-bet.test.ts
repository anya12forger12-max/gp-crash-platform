import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { HttpWalletClient, type WalletClient, type WalletMoveResult } from "../../services/game/src/wallet.js";
import { buildGameService } from "../../services/game/src/app.js";
import { CrashRoundEngine } from "../../services/game/src/engine.js";
import { PgGameRepository } from "../../services/game/src/repo.js";
import { GameRegistry, createCrashAdapter, createSlotEngine } from "../../services/game/src/engines/index.js";

/**
 * The instant (slot) bet, against real money in Postgres.
 *
 * `POST /v1/games/instant/:code/bets` moves a player's money -- it debits the stake
 * and credits the payout -- and until now **no test had ever executed it**. It was
 * not in the socket suite, not in the money-path suite, and not anywhere else: the
 * only coverage was of the engine module in isolation.
 *
 * That gap is not theoretical. The socket path went unexecuted for the whole life of
 * the platform and turned out to be broken in two independent ways: the realtime client
 * read a response field the game never returned, so every bet was reported as refused
 * after the money had been taken; and the wallet idempotency key was a fresh uuid per
 * request, so a double-tap debited twice. A route nobody executes cannot be found
 * broken, and "it is unit tested" says nothing about whether the two sides of an HTTP
 * conversation agree.
 *
 * So this suite drives the route the way a client would, and asserts on the stored
 * balance rather than on the response shape. The payout is deliberately *not* asserted
 * for a specific amount: it comes from the engine's outcome for a given seed, and
 * asserting a number here would be asserting the engine's constants rather than the
 * money path. What is asserted is that stake and payout combine exactly.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const base = (DATABASE_URL as string).split("?")[0];
const GAME_DATABASE_URL = `${base}?options=-csearch_path%3Dgame`;
const USER = "11111111-1111-4111-8111-111111111111";

function expectMoney(actual: string, expected: string, label: string): void {
  expect(new Decimal(actual).toFixed(8), `${label}: expected ${expected}, ledger holds ${actual}`).toBe(
    new Decimal(expected).toFixed(8),
  );
}

let pool: Pool;
let gamePool: Pool;
let redis: Redis;
let wallet: WalletService;
let walletUrl: string;
let gameUrl: string;
let closeGame: () => Promise<void>;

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

async function spin(amount: string, key = `k-${randomUUID()}`): Promise<{
  status: number;
  body: { data?: Record<string, unknown>; error?: { message?: string; code?: string } };
}> {
  const res = await fetch(`${gameUrl}/v1/games/instant/slot/bets`, {
    method: "POST",
    // the route debits body.userId, so the gateway identity must agree with it:
    // 401 without the header, 403 when it disagrees
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN, "x-user-id": USER },
    body: JSON.stringify({ userId: USER, amount, idempotencyKey: key }),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as never };
}

/**
 * A real wallet client that can be told to fail credits. Debit always passes
 * through to the real wallet so the stake is genuinely held; only the payout
 * leg is cut. That is how the "credit failed after retries" branch of the
 * instant-bet route is exercised against real Postgres without mocking the
 * settlement itself.
 */
class ControllableWallet implements WalletClient {
  creditShouldFail = false;

  constructor(private readonly inner: HttpWalletClient) {}

  debit(input: { userId: string; amount: string; type: string; idempotencyKey: string }): Promise<WalletMoveResult> {
    return this.inner.debit(input as never);
  }

  async credit(input: {
    userId: string;
    amount: string;
    type: string;
    idempotencyKey: string;
  }): Promise<WalletMoveResult> {
    if (this.creditShouldFail) {
      return { ok: false, balance: null, code: "WALLET_UNAVAILABLE", message: "simulated credit failure" };
    }
    return this.inner.credit(input as never);
  }
}

let controllableWallet: ControllableWallet;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
  gamePool = new Pool({ connectionString: GAME_DATABASE_URL, max: 4 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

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
  });

  // the real registry, exactly as production assembles it -- this is what makes the
  // slot reachable by a route at all
  const registry = new GameRegistry().register(createCrashAdapter()).register(createSlotEngine());

  controllableWallet = new ControllableWallet(new HttpWalletClient(walletUrl, SERVICE_TOKEN));

  const game = await buildGameService({
    env: {
      NODE_ENV: "test", PORT: 0, DATABASE_URL: GAME_DATABASE_URL, REDIS_URL, SERVICE_TOKEN,
      WALLET_URL: walletUrl, GAME_URL: "http://127.0.0.1:1", LOG_LEVEL: "silent",
    } as never,
    repo: gameRepo as never,
    redis: redis as never,
    engine: engine as never,
    wallet: controllableWallet as never,
    registry: registry as never,
  });
  const gAddr = await game.listen({ port: 0, host: "127.0.0.1" });
  gameUrl = `http://127.0.0.1:${gAddr.split(":").pop()}`;
  closeGame = async () => { await game.close(); };
}, 90_000);

afterAll(async () => {
  await closeGame?.().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  await gamePool?.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

/**
 * An instant bet has no round of its own, but the bet row is still recorded against
 * the most recent round so history queries work. So a round has to exist -- which is
 * also why the route now refuses before the debit rather than after it.
 */
async function seedRound(): Promise<void> {
  const { createHash } = await import("node:crypto");
  // the bet is recorded against a round *of the game it was placed on*, so this
  // has to be the slot game's round -- a crash round does not satisfy
  // `getLatestRoundId(slotId)` and the route refuses before the debit
  const { rows: games } = await gamePool.query<{ id: number }>("SELECT id FROM games WHERE code = 'slot'");
  const seed = "it-slot-seed";
  const { rows: seeds } = await gamePool.query<{ id: string }>(
    "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3) RETURNING id",
    [randomUUID(), seed, createHash("sha256").update(seed).digest("hex")],
  );
  await new PgGameRepository(gamePool).createRound({
    id: randomUUID(), gameId: games[0]!.id, roundNumber: Math.floor(Math.random() * 1e6),
    serverSeedId: seeds[0]!.id, seedHash: createHash("sha256").update(seed).digest("hex"),
    clientSeed: "it-client", nonce: "1", crashPoint: "2.00",
  });
}

beforeEach(async () => {
  controllableWallet.creditShouldFail = false;
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE bets RESTART IDENTITY CASCADE");
  await gamePool.query("TRUNCATE user_seeds RESTART IDENTITY CASCADE");
  await seedRound();
  await wallet.handleUserRegistered({ userId: USER });
  await credit("1000.00000000");
});

describe("an instant (slot) bet, against real money in Postgres", () => {
  it("takes the stake and pays the engine's outcome, to the cent", async () => {
    const before = await storedBalance();
    const { status, body } = await spin("10.00000000");

    expect(status, `spin refused: ${body.error?.message}`).toBe(200);

    // the bet is recorded with an amount, so the route really did resolve an engine
    const bet = body.data?.bet as { amount?: string; status?: string } | undefined;
    expect(bet?.amount).toBe("10.00000000");

    const after = await storedBalance();
    const payout = new Decimal(bet?.status === "lost" ? "0" : String(body.data?.payout ?? "0"));
    // stake + payout, exactly. A lost spin is the debit alone; a win adds the payout.
    expectMoney(after, new Decimal(before).minus("10.00000000").plus(payout).toFixed(8), "balance after the spin");
  }, 30_000);

  it("records the bet in Postgres rather than only answering", async () => {
    await spin("10.00000000");
    const { rows } = await gamePool.query<{ amount: string; status: string }>(
      "SELECT amount::text AS amount, status FROM bets ORDER BY created_at DESC LIMIT 1",
    );
    expect(rows[0]?.amount).toBe("10.00000000");
    // an instant game settles immediately, so a row still sitting 'placed' would mean
    // the outcome was computed and never written
    expect(["won", "lost", "cashed_out"]).toContain(rows[0]?.status);
  }, 30_000);

  it("replays a retried spin instead of taking the money twice", async () => {
    /**
     * The same key twice must be one stake. This is the property that protects a
     * double-tap, and it is a different mechanism from the crash path's -- here the
     * bet row is written before the payout, so the replay is decided by the bet.
     */
    const key = `k-${randomUUID()}`;
    const before = await storedBalance();
    const first = await spin("10.00000000", key);
    expect(first.status).toBe(200);
    const afterFirst = await storedBalance();

    const second = await spin("10.00000000", key);
    expect(second.status).toBe(200);
    expect((await gamePool.query("SELECT count(*)::int AS n FROM bets")).rows[0]!.n).toBe(1);
    // and no second debit
    expectMoney(await storedBalance(), afterFirst, "balance after a retried spin");
    expect(new Decimal(afterFirst).lt(new Decimal(before))).toBe(true);
  }, 30_000);

  it("refuses a stake larger than the balance and takes nothing", async () => {
    const before = await storedBalance();
    const { status, body } = await spin("99999.00000000");
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.error?.code ?? "").toMatch(/INSUFFICIENT_FUNDS|BET_LIMIT/);
    expectMoney(await storedBalance(), before, "balance after a refused spin");
    expect((await gamePool.query("SELECT count(*)::int AS n FROM bets")).rows[0]!.n).toBe(0);
  }, 30_000);

  it("refuses a timed game on the instant route instead of half-handling it", async () => {
    // crash is `timed`; the instant route exists precisely because a timed game has no
    // round window, so reaching it here must be refused rather than fudged
    const res = await fetch(`${gameUrl}/v1/games/instant/crash/bets`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN, "x-user-id": USER },
      body: JSON.stringify({ userId: USER, amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` }),
    });
    expect(res.status).toBe(422);
    expect(await storedBalance()).toBe("1000.00000000");
  }, 30_000);

  it("writes the settlement to the durable stream, so a consumer can replay it", async () => {
    /**
     * The `XADD` argument order, against a real Redis.
     *
     * Redis wants its trimming options *before* the id (`XADD key [MAXLEN ...]
     * * field value`); with MAXLEN after the pair it reads a third field name
     * with no value and every durable publish in the platform failed with
     * "wrong number of arguments for 'xadd'" -- including the credit leg of the
     * bet this suite places. ioredis-mock never noticed, so this assertion is
     * the only thing that names it.
     */
    const before = await redis.xlen("events:bet.settled");
    const spun = await spin("10.00000000");
    expect(spun.status, `spin refused: ${spun.body.error?.message}`).toBe(200);

    const after = await redis.xlen("events:bet.settled");
    expect(after, "the settlement was never appended to the stream").toBeGreaterThan(before);

    const entries = await redis.xrange("events:bet.settled", "-", "+");
    const last = entries[entries.length - 1];
    expect(last).toBeDefined();
    const [field, raw] = last![1];
    expect(field).toBe("envelope");
    const envelope = JSON.parse(String(raw)) as { type: string; payload: Record<string, unknown> };
    expect(envelope.type).toBe("bet.settled");
    expect(String(envelope.payload.status)).toMatch(/^(won|lost|cashed_out|cancelled)$/);
  }, 30_000);

  it("reports a win whose payout never reached the wallet as unpaid, not cashed out", async () => {
    /**
     * The stake was taken and the engine decided a win, but the credit leg failed
     * after retries. The contract is honesty: the bet stays `placed` (never
     * `cashed_out`), both the bet's payout and the reported payout are zero, and
     * the stored row matches the response -- so no client or leaderboard can be
     * told money moved when it did not. Without this guard the pre-fix route
     * promoted the bet to `cashed_out` and reported a non-zero payout that the
     * player's balance never received.
     */
    controllableWallet.creditShouldFail = true;
    const before = await storedBalance();

    // the slot loses on any reel showing symbol 0 (~1/8 per reel), so spin until a
    // win surfaces -- only a win attempts the credit and reaches the failure branch.
    // every spin debits its stake, so the balance drop is spins x 10, not one stake.
    let status = 0;
    let spins = 0;
    let body: { data?: { bet?: { status?: string; payout?: string }; outcome?: { status?: string; payout?: string }; payoutDelivered?: boolean } } = {};
    for (let i = 0; i < 20; i++) {
      const spun = await spin("10.00000000");
      spins += 1;
      status = spun.status;
      body = spun.body as typeof body;
      if (body.data?.outcome?.status === "won") break;
    }
    expect(status, `spin refused: ${JSON.stringify(body)}`).toBe(200);
    expect(body.data?.outcome?.status, "never reached a winning spin").toBe("won");

    // the behavioural contract first: an unpaid win is still `placed` with zero
    // payout. if the pre-fix route runs, bet.status is `cashed_out` and the
    // payout is the multiplier amount, and this is the line that names it.
    expect(body.data?.bet?.status, "an unpaid win must not be reported as cashed_out").toBe("placed");
    expect(body.data?.bet?.payout).toBe("0.00000000");
    expect(body.data?.outcome?.payout).toBe("0.00000000");
    expect(body.data?.payoutDelivered).toBe(false);

    // the stored row must match the response: still placed, still zero payout
    const { rows } = await gamePool.query<{ status: string; payout: string }>(
      "SELECT status, payout::text AS payout FROM bets ORDER BY created_at DESC LIMIT 1",
    );
    expect(rows[0]?.status).toBe("placed");
    expect(rows[0]?.payout).toBe("0.00000000");

    // every spin's stake was taken, and the winning spin's payout was not credited
    expectMoney(
      await storedBalance(),
      new Decimal(before).minus(new Decimal(spins).times("10.00000000")).toFixed(8),
      `balance after ${spins} spins, the last an unpaid win`,
    );
  }, 30_000);
});
