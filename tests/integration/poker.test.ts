import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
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
import { deriveDeck } from "../../services/game/src/blackjack.js";
import { createTable as createPokerTable } from "../../services/game/src/poker-table.js";

/**
 * Multiplayer poker against a real database and a real wallet.
 *
 * The unit suites prove the rules and the route protocol against fakes. Three
 * things this game leans on are properties of Postgres, not of a fake:
 *
 *  1. **The version compare-and-swap.** Every table mutation is
 *     `UPDATE ... WHERE version = $read`, and "two seats acting at once cannot
 *     both commit the state they computed from the same read" is exactly that
 *     predicate. A fake that returns null for a stale version proves the route
 *     handles a loss; only Postgres proves the predicate fires.
 *  2. **JSONB state.** Seats, hole cards and community cards are numbers in an
 *     array. A driver that hands them back as strings breaks the evaluator in
 *     production only.
 *  3. **The deterministic post key against the real wallet.** The duplicate-post
 *     guarantee is a wallet idempotency key plus a unique bet key; both are
 *     emulated carefully in the fake, and this file runs them for real.
 *
 * The shoe is derived from the seed row the test reads back after the table is
 * created, so the expected cards are computed independently of the service.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const base = (DATABASE_URL as string).split("?")[0];
const GAME_DATABASE_URL = `${base}?options=-csearch_path%3Dgame`;
const USER = "66666666-6666-4666-8666-666666666666";
const OTHER = "77777777-7777-4777-8777-777777777777";

function expectMoney(actual: string, expected: string, label: string): void {
  expect(new Decimal(actual).toFixed(8), `${label}: expected ${expected}, holds ${actual}`).toBe(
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
let repo: PgGameRepository;
const published: Array<{ type: string; payload: Record<string, unknown> }> = [];

async function storedBalance(userId: string): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM wallets WHERE user_id = $1",
    [userId],
  );
  return rows[0]?.balance ?? "";
}

async function credit(userId: string, amount: string): Promise<void> {
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE_TOKEN },
    body: JSON.stringify({
      userId,
      amount,
      type: "deposit",
      referenceType: "payment",
      referenceId: randomUUID(),
      idempotencyKey: `deposit-${randomUUID()}`,
    }),
  });
  expect(res.status, "credit failed").toBeLessThan(300);
}

interface RouteBody {
  success?: boolean;
  data?: Record<string, unknown>;
  error?: { code?: string; message?: string };
}

async function call(
  method: "GET" | "POST",
  path: string,
  userId: string,
  body: Record<string, unknown> = {},
): Promise<{ status: number; body: RouteBody }> {
  const res = await fetch(`${gameUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-user-id": userId },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as RouteBody };
}

const readTable = (userId: string) => call("GET", "/v1/games/poker/table", userId);
const join = (userId: string) => call("POST", "/v1/games/poker/table/join", userId, { userId });
const deal = (userId: string) => call("POST", "/v1/games/poker/table/hands", userId, {});
const act = (userId: string, action: "fold" | "post") =>
  call("POST", "/v1/games/poker/table/acts", userId, { userId, action });

interface Snapshot {
  status: string;
  round: number;
  roundName: string | null;
  handNo: number;
  potChips: number;
  community: number[];
  toAct: string | null;
  seats: Array<{ userId: string; folded: boolean; posts: number; holeCards: number[] | null }>;
  result: Array<{ userId: string; chips: number }> | null;
}

interface TablePayload {
  tableId: string;
  installment: string;
  potAmount: string;
  settled: boolean;
  view: Snapshot;
  replay?: boolean;
  balance?: string | null;
}

const data = (body: RouteBody): TablePayload => body.data as unknown as TablePayload;

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
  gamePool = new Pool({ connectionString: GAME_DATABASE_URL, max: 6 });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  repo = new PgGameRepository(gamePool);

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
    config: { minBet: "1.00000000", maxBet: "1000000.00000000", houseEdge: "0.01000000" } as never,
    wallet: new HttpWalletClient(walletUrl, SERVICE_TOKEN) as never,
    publish: async () => undefined,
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
    publish: (async (type: string, payload: Record<string, unknown>) => {
      published.push({ type, payload });
      return { streamKey: `events:${type}`, id: "1" };
    }) as never,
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

beforeEach(async () => {
  published.length = 0;
  await pool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await gamePool.query(
    "TRUNCATE poker_tables, blackjack_hands, bets, game_rounds, user_seeds, server_seeds RESTART IDENTITY CASCADE",
  );
  await wallet.handleUserRegistered({ userId: USER });
  await wallet.handleUserRegistered({ userId: OTHER });
  await credit(USER, "1000.00000000");
  await credit(OTHER, "1000.00000000");
});

/** The seed the table's shoe derives from, read back after the table exists. */
async function tableSeed(): Promise<string> {
  const { rows } = await gamePool.query<{ seed: string }>(
    "SELECT seed FROM server_seeds WHERE id = (SELECT server_seed_id FROM poker_tables)",
  );
  if (!rows[0]) throw new Error("poker table has no seed row");
  return rows[0].seed;
}

describe("the poker table row, executed by Postgres", () => {
  it("lets exactly one of two concurrent claims commit the state it read", async () => {
    /**
     * The whole concurrency design, raced against the database.
     *
     * Both writers read the same version and both computed a state from it. If
     * the predicate were missing or wrong, both would commit and one seat's
     * decision would silently overwrite the other's -- a pot paid from a state
     * neither request ever saw.
     */
    const seedId = randomUUID();
    await gamePool.query(
      "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3)",
      [seedId, "it-poker-cas-seed", "00".repeat(32)],
    );
    const tableId = randomUUID();
    const inserted = await repo.insertPokerTable({
      id: tableId,
      state: createPokerTable(),
      serverSeedId: seedId,
      clientSeed: "poker-table",
    });

    const [a, b] = await Promise.all([
      repo.claimPokerTable({
        id: tableId,
        expectedVersion: inserted.version,
        state: { ...inserted.state, handNo: 1 },
        installment: "1.00000000",
        settledAt: null,
      }),
      repo.claimPokerTable({
        id: tableId,
        expectedVersion: inserted.version,
        state: { ...inserted.state, handNo: 2 },
        installment: "1.00000000",
        settledAt: null,
      }),
    ]);
    const winners = [a, b].filter(Boolean);
    expect(winners).toHaveLength(1);

    const stored = await repo.getPokerTable(tableId);
    expect(stored!.version).toBe(inserted.version + 1);
    // the row agrees with whichever claim won; a torn write would fail this
    expect(stored!.state.handNo).toBe(winners[0]!.state.handNo);
    expectMoney(stored!.installment, "1.00000000", "claimed installment");
  });

  it("round-trips seats and cards through jsonb as numbers", async () => {
    const seedId = randomUUID();
    await gamePool.query(
      "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3)",
      [seedId, "it-poker-jsonb-seed", "11".repeat(32)],
    );
    const tableId = randomUUID();
    const state = createPokerTable();
    state.seats.push({ userId: USER, folded: false, posts: 0, holeCards: [12, 25] });
    state.community = [1, 14, 27, 40, 51];
    await repo.insertPokerTable({ id: tableId, state, serverSeedId: seedId, clientSeed: "poker-table" });

    const read = await repo.getPokerTable(tableId);
    expect(read!.state.seats[0]!.holeCards!.every((c) => typeof c === "number")).toBe(true);
    expect(read!.state.seats[0]!.holeCards).toEqual([12, 25]);
    expect(read!.state.community).toEqual([1, 14, 27, 40, 51]);
  });
});

describe("a poker hand over real HTTP, against a real wallet", () => {
  it("seats two players, deals from the table's own seed, and settles a fold-out exactly", async () => {
    const beforeUser = await storedBalance(USER);
    const beforeOther = await storedBalance(OTHER);

    const first = await readTable(USER);
    expect(first.status, `read refused: ${first.body.error?.message}`).toBe(200);
    expect(data(first.body).view.seats).toHaveLength(0);

    expect((await join(USER)).status).toBe(200);
    expect((await join(OTHER)).status).toBe(200);
    const dealt = await deal(USER);
    expect(dealt.status, `deal refused: ${dealt.body.error?.message}`).toBe(200);
    const view = data(dealt.body).view;
    expect(view.status).toBe("playing");
    expect(view.handNo).toBe(1);
    // the installment comes from config at deal time, padded as money travels
    expectMoney(data(dealt.body).installment, "1.00000000", "installment");

    // The cards are the shoe derived from the seed row this test read back, so
    // the service cannot have dealt anything of its own choosing. Seat order is
    // join order: USER is seat 0 and takes the deck's 1st and 3rd cards.
    const deck = deriveDeck(await tableSeed(), "poker-table", 1);
    expect(view.seats[0]!.holeCards).toEqual([deck[0], deck[2]]);
    // seat 1 belongs to the other player: this response is USER's own view
    expect(view.seats[1]!.holeCards).toBeNull();

    // privacy is the service's: another seat's read carries no hole cards for
    // anyone but its own holder
    const theirView = data((await readTable(OTHER)).body).view;
    expect(theirView.seats[0]!.holeCards).toBeNull();
    expect(theirView.seats[1]!.holeCards).toEqual([deck[1], deck[3]]);

    const stake = data(dealt.body).installment;
    const posted = await act(USER, "post");
    expect(posted.status, `post refused: ${posted.body.error?.message}`).toBe(200);
    expect(data(posted.body).view.potChips).toBe(1);
    expectMoney(String(data(posted.body).balance), new Decimal(beforeUser).minus(stake).toFixed(8), "balance after a post");
    expectMoney(await storedBalance(USER), new Decimal(beforeUser).minus(stake).toFixed(8), "stored balance after a post");

    expect((await act(OTHER, "post")).status).toBe(200);
    const folded = await act(USER, "fold");
    expect(folded.status, `fold refused: ${folded.body.error?.message}`).toBe(200);
    expect(data(folded.body).view.status).toBe("complete");
    expect(data(folded.body).view.result).toEqual([{ userId: OTHER, chips: 2 }]);
    expect(data(folded.body).settled).toBe(true);

    // two stakes held, one winner: the table's money is only redistributed
    const stakeD = new Decimal(stake);
    expectMoney(await storedBalance(USER), new Decimal(beforeUser).minus(stakeD).toFixed(8), "loser's balance");
    expectMoney(
      await storedBalance(OTHER),
      new Decimal(beforeOther).minus(stakeD).plus(stakeD.times(2)).toFixed(8),
      "winner's balance",
    );

    // the rows and the events agree with the money, which is what history reads
    const { rows: bets } = await gamePool.query<{ user_id: string; status: string; payout: string }>(
      "SELECT user_id, status, payout::text AS payout FROM bets ORDER BY created_at, id",
    );
    expect(bets).toHaveLength(2);
    const lost = bets.find((b) => b.user_id === USER)!;
    const won = bets.find((b) => b.user_id === OTHER)!;
    expect(lost.status).toBe("lost");
    expectMoney(lost.payout, "0.00000000", "loser's payout");
    expect(won.status).toBe("cashed_out");
    expectMoney(won.payout, stakeD.times(2).toFixed(8), "winner's payout");

    expect(published.filter((e) => e.type === "bet.settled")).toHaveLength(2);
    for (const e of published.filter((p) => p.type === "bet.settled")) {
      expect(["lost", "cashed_out"]).toContain(e.payload.status);
      expect(e.payload.game).toBe("poker");
      expect(e.payload.roundId).toBeTruthy();
    }

    // the completion marker is set, so a re-read is a no-op and cannot pay or
    // publish a second time
    const again = await readTable(USER);
    expect(data(again.body).settled).toBe(true);
    expect(published.filter((e) => e.type === "bet.settled")).toHaveLength(2);
  }, 60_000);

  it("takes one stake for a duplicate post instead of two", async () => {
    await readTable(USER);
    await join(USER);
    await join(OTHER);
    expect((await deal(USER)).status).toBe(200);

    const before = await storedBalance(USER);
    const first = await act(USER, "post");
    expect(first.status).toBe(200);
    const stake = data(first.body).installment;

    // the same decision again: the deterministic key hits the wallet's own
    // idempotency and the bet row's unique index, so nothing moves twice
    const second = await act(USER, "post");
    expect(second.status, `duplicate refused: ${second.body.error?.message}`).toBe(200);
    expect(data(second.body).replay).toBe(true);
    expectMoney(await storedBalance(USER), new Decimal(before).minus(stake).toFixed(8), "balance after a duplicate post");

    const { rows } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM bets");
    expect(rows[0]!.n).toBe(1);
  }, 60_000);

  it("refuses a decision from the wrong seat and a caller who is not the player in the body", async () => {
    await readTable(USER);
    await join(USER);
    await join(OTHER);
    expect((await deal(USER)).status).toBe(200);
    const before = await storedBalance(USER);

    // seat order: USER acts first, so OTHER is early
    const early = await act(OTHER, "post");
    expect(early.status).toBe(409);
    expect(early.body.error?.code).toBe("NOT_YOUR_TURN");
    expectMoney(await storedBalance(USER), before, "balance after a refused turn");

    // and the body must name the authenticated caller
    const spoofed = await call("POST", "/v1/games/poker/table/acts", USER, { userId: OTHER, action: "post" });
    expect(spoofed.status).toBe(403);
    expectMoney(await storedBalance(OTHER), "1000.00000000", "spoofed player's balance");
    const { rows } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM bets");
    expect(rows[0]!.n).toBe(0);
  }, 60_000);
});
