import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { createHash, randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { HttpWalletClient } from "../../services/game/src/wallet.js";
import { buildGameService } from "../../services/game/src/app.js";
import { CrashRoundEngine } from "../../services/game/src/engine.js";
import { PgGameRepository, type BlackjackHandUpdate } from "../../services/game/src/repo.js";
import { GameRegistry, createCrashAdapter, createSlotEngine } from "../../services/game/src/engines/index.js";
import {
  cardFromIndex,
  dealInitialHands,
  deriveDeck,
  handValue,
  isNatural,
  playDealer,
  resolveStand,
} from "../../services/game/src/blackjack.js";
import { serverSeedHash } from "@gp/shared-types";

/**
 * Blackjack against a real database and a real wallet.
 *
 * Every blackjack assertion so far ran against an in-memory fake. That fake is
 * careful -- it emulates the unique index as a `23505` and stores money at 8dp
 * -- but "careful fake" is still a fake, and the two things this game leans on
 * are properties of Postgres, not of the fake:
 *
 *  1. **The conditional update.** Settlement is claimed by
 *     `UPDATE ... WHERE status = 'player_turn' AND deck_index = $2`, and the
 *     whole "two stands cannot both settle" guarantee is that Postgres
 *     serialises those statements. If the CTE or the predicate were wrong, every
 *     unit test would still pass and a player could be paid twice.
 *  2. **JSONB card storage.** Cards are numbers in an array; a driver that
 *     returns them as strings, or as an object, breaks `handValue` in production
 *     only.
 *
 * So this file does both halves: the repository's SQL executed by Postgres, and
 * the deal/hit/stand routes over real HTTP with the real wallet debiting and
 * crediting real balances. The shoe is derived from a seed the test itself
 * inserted, so the expected cards and the expected payout are known before the
 * request is sent -- the money can be checked exactly rather than approximately.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE_TOKEN = "integration-service-token-0123456789";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const base = (DATABASE_URL as string).split("?")[0];
const GAME_DATABASE_URL = `${base}?options=-csearch_path%3Dgame`;
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const STAKE = "10.00000000";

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

async function storedBalance(userId = USER): Promise<string> {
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

async function post(path: string, body: Record<string, unknown>, userId = USER): Promise<{ status: number; body: RouteBody }> {
  const res = await fetch(`${gameUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-id": userId },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as RouteBody };
}

const deal = (key: string, amount = STAKE, userId = USER) =>
  post("/v1/games/blackjack/hands", { userId, amount, idempotencyKey: key }, userId);

const stand = (id: string, userId = USER) => post(`/v1/games/blackjack/hands/${id}/stand`, {}, userId);

const hit = (id: string, userId = USER) => post(`/v1/games/blackjack/hands/${id}/hit`, {}, userId);

interface HandView {
  id: string;
  amount: string;
  status: string;
  playerCards: Array<{ rank?: string; suit?: string; value?: number } | { hidden?: boolean }>;
  dealerCards: Array<{ rank?: string; suit?: string; value?: number } | { hidden?: boolean }>;
  playerTotal: number;
  dealerTotal: number;
  result: "won" | "lost" | "push" | null;
  multiplier: string | null;
  payout: string;
  payoutDelivered: boolean;
}

const view = (body: RouteBody): HandView => body.data?.hand as HandView;
const outcome = (body: RouteBody) => body.data?.outcome as { status: string; multiplier: string; payout: string } | undefined;

/**
 * Insert the server seed the shoe will be derived from.
 *
 * Nothing else may exist, because `activeSeed()` takes the newest unrevealed
 * seed and the test has to know exactly which commitment the dealer drew from.
 */
async function seedServer(value: string): Promise<void> {
  await gamePool.query(
    "INSERT INTO server_seeds (id, seed, seed_hash) VALUES ($1, $2, $3)",
    [randomUUID(), value, serverSeedHash(value)],
  );
}

/**
 * Search for a seed whose opening deal satisfies a predicate.
 *
 * The first hand of a test always uses nonce 1 and the default client seed, so
 * the shoe is a pure function of the server seed. Searching for the hand a test
 * needs is deterministic and it is also the strongest form of the assertion:
 * the cards that come back are checked against a deck derived independently of
 * the service, so a route that dealt something else could not pass.
 */
interface Opening {
  seed: string;
  deck: number[];
  player: number[];
  dealer: number[];
  playerTotal: number;
}

function findSeed(predicate: (o: Opening) => boolean, label: string): Opening {
  for (let i = 0; i < 6000; i++) {
    const seed = `it-blackjack-${i}`;
    const deck = deriveDeck(seed, "changeme", 1);
    const dealt = dealInitialHands(deck);
    const candidate: Opening = {
      seed,
      deck,
      player: dealt.playerCards,
      dealer: dealt.dealerCards,
      playerTotal: handValue(dealt.playerCards).total,
    };
    if (predicate(candidate)) return candidate;
  }
  throw new Error(`no seed found for: ${label}`);
}

/** What the dealer does after this opening, from the same shoe. */
const dealerPlays = (o: Opening) => playDealer(o.dealer, o.deck, 4);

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
    "TRUNCATE blackjack_hands, bets, game_rounds, user_seeds, server_seeds RESTART IDENTITY CASCADE",
  );
  await wallet.handleUserRegistered({ userId: USER });
  await wallet.handleUserRegistered({ userId: OTHER });
  await credit(USER, "1000.00000000");
});

/** A hand row with everything its foreign keys require, built the way the route builds one. */
async function seedHand(
  opts: { seed?: string; key?: string } = {},
): Promise<{ handId: string; seed: string; roundId: string }> {
  const seedValue = opts.seed ?? "it-blackjack-repo-seed";
  await seedServer(seedValue);
  const { rows: games } = await gamePool.query<{ id: number }>(
    "SELECT id FROM games WHERE code = 'blackjack'",
  );
  const game = games[0];
  if (!game) throw new Error("blackjack game row missing; migration 005 did not run");

  const seed = await repo.getActiveServerSeed();
  if (!seed) throw new Error("server seed did not survive the insert");
  const round = await repo.createRound({
    id: randomUUID(),
    gameId: game.id,
    roundNumber: String(Number(await repo.getLatestRoundNumber(game.id)) + 1),
    serverSeedId: seed.id,
    seedHash: seed.seedHash,
    clientSeed: "blackjack-ledger",
    nonce: "0",
    crashPoint: "0",
  });
  const deck = deriveDeck(seedValue, "changeme", 1);
  const dealt = dealInitialHands(deck);
  const key = opts.key ?? `bj-key-${randomUUID()}`;
  const betId = randomUUID();
  await repo.insertBet({
    id: betId,
    userId: USER,
    roundId: round.id,
    gameId: game.id,
    amount: STAKE,
    autoCashout: null,
    clientSeed: "changeme",
    nonce: "1",
    idempotencyKey: `bet-${key}`,
  });
  const hand = await repo.insertBlackjackHand({
    id: randomUUID(),
    userId: USER,
    gameId: game.id,
    roundId: round.id,
    betId,
    amount: STAKE,
    playerCards: dealt.playerCards,
    dealerCards: dealt.dealerCards,
    deckIndex: dealt.deckIndex,
    serverSeedId: seed.id,
    clientSeed: "changeme",
    nonce: "1",
    idempotencyKey: key,
  });
  return { handId: hand.id, seed: seedValue, roundId: round.id };
}

describe("the blackjack repository, executed by Postgres", () => {
  it("stores and returns cards as numbers through jsonb, with the seed's hash joined on", async () => {
    const { handId, seed } = await seedHand();
    const read = await repo.getBlackjackHand(handId);
    expect(read).not.toBeNull();
    // jsonb round-trips the array; a driver that handed back strings would break
    // handValue in production and nowhere else
    expect(Array.isArray(read!.playerCards)).toBe(true);
    expect(read!.playerCards.every((c) => typeof c === "number")).toBe(true);
    expect(read!.playerCards).toEqual(dealInitialHands(deriveDeck(seed, "changeme", 1)).playerCards);
    expect(read!.dealerCards).toEqual(dealInitialHands(deriveDeck(seed, "changeme", 1)).dealerCards);
    expect(read!.deckIndex).toBe(4);
    expect(read!.serverSeedHash).toBe(serverSeedHash(seed));
    expectMoney(read!.amount, STAKE, "stored hand amount");
    expect(read!.status).toBe("player_turn");
    expect(read!.result).toBeNull();
    expect(read!.payoutDelivered).toBe(false);
  });

  it("refuses a second hand with the same idempotency key", async () => {
    const { handId } = await seedHand({ key: "bj-dup-key" });
    const original = await repo.getBlackjackHand(handId);
    const { rows: games } = await gamePool.query<{ id: number }>("SELECT id FROM games WHERE code = 'blackjack'");
    const seed = await repo.getActiveServerSeed();
    const duplicate = {
      userId: USER,
      gameId: games[0]!.id,
      roundId: original!.roundId,
      betId: original!.betId,
      amount: STAKE,
      playerCards: [0, 2],
      dealerCards: [1, 3],
      deckIndex: 4,
      serverSeedId: seed!.id,
      clientSeed: "changeme",
      nonce: "1",
      idempotencyKey: "bj-dup-key",
    };
    // the unique index is what makes the duplicate deal route replay rather than
    // stake twice; the fake emulates it, this proves Postgres really raises it
    await expect(repo.insertBlackjackHand({ id: randomUUID(), ...duplicate })).rejects.toThrow();
    const { rows } = await gamePool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM blackjack_hands WHERE idempotency_key = $1",
      ["bj-dup-key"],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("lets exactly one of two concurrent settlements claim the hand", async () => {
    /**
     * The property the whole design rests on, raced against the database.
     *
     * Both requests believe the hand is `player_turn` at deck index 4 and both
     * send a full settlement. If Postgres did not serialise them, both would
     * return a row, the route would pay twice, and history would see two
     * settlements for one bet.
     */
    const { handId } = await seedHand();
    const settle = (payout: string, result: "won" | "lost"): BlackjackHandUpdate => ({
      playerCards: [0, 2],
      dealerCards: [1, 3],
      deckIndex: 6,
      status: "settled",
      result,
      multiplier: result === "won" ? "2.00000000" : "0.00000000",
      payout,
      settledAt: new Date().toISOString(),
    });

    const [a, b] = await Promise.all([
      repo.updateBlackjackHand(handId, 4, settle("20.00000000", "won")),
      repo.updateBlackjackHand(handId, 4, settle("0.00000000", "lost")),
    ]);
    const winners = [a, b].filter(Boolean);
    expect(winners).toHaveLength(1);

    const stored = await repo.getBlackjackHand(handId);
    expect(stored!.status).toBe("settled");
    // the row agrees with whichever claim won; a torn write would fail this
    expect(stored!.payout).toBe(winners[0]!.payout);
    expect(stored!.result).toBe(winners[0]!.result);
    expect(stored!.settledAt).not.toBeNull();
  });

  it("refuses an update at a stale shoe position", async () => {
    const { handId } = await seedHand();
    const update = (deckIndex: number): BlackjackHandUpdate => ({
      playerCards: [0, 2, 13],
      dealerCards: [1, 3],
      deckIndex,
      status: "player_turn",
      result: null,
      multiplier: null,
      payout: STAKE,
      settledAt: null,
    });
    expect(await repo.updateBlackjackHand(handId, 4, update(5))).not.toBeNull();
    // a hit that read deck index 4 before the first one committed must lose
    expect(await repo.updateBlackjackHand(handId, 4, update(5))).toBeNull();
    const stored = await repo.getBlackjackHand(handId);
    expect(stored!.deckIndex).toBe(5);
    expect(stored!.playerCards).toHaveLength(3);
  });

  it("records whether an owed payout reached the wallet", async () => {
    const { handId } = await seedHand();
    await repo.setBlackjackPayoutDelivered(handId, true);
    expect((await repo.getBlackjackHand(handId))!.payoutDelivered).toBe(true);
    await repo.setBlackjackPayoutDelivered(handId, false);
    expect((await repo.getBlackjackHand(handId))!.payoutDelivered).toBe(false);
  });
});

describe("a blackjack hand over real HTTP, against a real wallet", () => {
  it("deals from the committed shoe, then settles exactly the amount the rules say", async () => {
    const opening = findSeed(
      (o) => !isNatural(o.player) && !isNatural(o.dealer) && o.playerTotal >= 17,
      "a standable opening",
    );
    await seedServer(opening.seed);

    const before = await storedBalance();
    const dealt = await deal(`bj-${randomUUID()}`);
    expect(dealt.status, `deal refused: ${dealt.body.error?.message}`).toBe(200);
    const hand = view(dealt.body);

    // the cards are the shoe derived from the seed this test inserted, so the
    // service cannot have dealt anything of its own choosing
    expect(hand.playerCards).toEqual(opening.player.map(cardFromIndex));
    expect(hand.dealerCards[1]).toEqual({ hidden: true });
    expect(hand.playerTotal).toBe(opening.playerTotal);
    // the dealer's total counts only the up-card while the hole card is down
    expect(hand.dealerTotal).toBe(handValue([opening.dealer[0]!]).total);
    expectMoney(String(dealt.body.data?.balance), new Decimal(before).minus(STAKE).toFixed(8), "balance after the deal");
    expectMoney(await storedBalance(), new Decimal(before).minus(STAKE).toFixed(8), "stored balance after the deal");

    const played = dealerPlays(opening);
    const resolution = resolveStand(opening.player, played.dealerCards);
    const expectedPayout =
      resolution.result === "lost" ? "0.00000000" : new Decimal(STAKE).times(resolution.multiplier).toFixed(8);

    const stood = await stand(hand.id);
    expect(stood.status, `stand refused: ${stood.body.error?.message}`).toBe(200);
    expect(view(stood.body).status).toBe("settled");
    expect(view(stood.body).result).toBe(resolution.result);
    expect(view(stood.body).payoutDelivered).toBe(true);
    expectMoney(view(stood.body).payout, expectedPayout, "reported payout");
    expectMoney(outcome(stood.body)!.payout, expectedPayout, "outcome payout");

    const expectedBalance = new Decimal(before).minus(STAKE).plus(expectedPayout).toFixed(8);
    expectMoney(await storedBalance(), expectedBalance, "stored balance after settlement");

    // the row and the bet agree with the money, which is what history reads
    const { rows: hands } = await gamePool.query<{ result: string; payout: string; payout_delivered: boolean }>(
      "SELECT result, payout::text AS payout, payout_delivered FROM blackjack_hands WHERE id = $1",
      [hand.id],
    );
    expect(hands[0]!.result).toBe(resolution.result);
    expect(hands[0]!.payout).toBe(expectedPayout);
    expect(hands[0]!.payout_delivered).toBe(true);

    const { rows: bets } = await gamePool.query<{ status: string; payout: string }>(
      "SELECT status, payout::text AS payout FROM bets",
    );
    expect(bets[0]!.status).toBe(
      resolution.result === "lost" ? "lost" : resolution.result === "push" ? "cancelled" : "cashed_out",
    );
    expectMoney(bets[0]!.payout, expectedPayout, "bet payout");

    // one settlement event, carrying a status history accepts
    const settlements = published.filter((e) => e.type === "bet.settled");
    expect(settlements).toHaveLength(1);
    expect(settlements[0]!.payload).toMatchObject({
      status: bets[0]!.status,
      payout: expectedPayout,
      game: "blackjack",
    });
  }, 60_000);

  it("pays a natural 3:2 without letting the player act on it", async () => {
    const opening = findSeed((o) => isNatural(o.player) && !isNatural(o.dealer), "a natural");
    await seedServer(opening.seed);
    const before = await storedBalance();

    const dealt = await deal(`bj-${randomUUID()}`);
    expect(dealt.status).toBe(200);
    const hand = view(dealt.body);
    expect(hand.status).toBe("settled");
    expect(hand.result).toBe("won");
    expectMoney(hand.payout, "25.00000000", "natural payout");
    expectMoney(outcome(dealt.body)!.multiplier, "2.50000000", "natural multiplier");

    // the stake was taken and the win credited, in one request
    expectMoney(await storedBalance(), new Decimal(before).minus(STAKE).plus("25.00000000").toFixed(8), "balance after a natural");

    // and the hand cannot be played further
    const further = await hit(hand.id);
    expect(further.status).toBe(422);
    expect(further.body.error?.code).toBe("BET_WINDOW_CLOSED");
    expectMoney(await storedBalance(), new Decimal(before).plus("15.00000000").toFixed(8), "balance after a refused hit");
  }, 60_000);

  it("replays a duplicate deal instead of staking the player twice", async () => {
    await seedServer(findSeed((o) => !isNatural(o.player) && !isNatural(o.dealer), "any opening").seed);
    const key = `bj-${randomUUID()}`;
    const before = await storedBalance();

    const first = await deal(key);
    expect(first.status).toBe(200);
    const second = await deal(key);
    expect(second.status).toBe(200);
    expect(second.body.data?.replay).toBe(true);
    expect(view(second.body).id).toBe(view(first.body).id);

    expectMoney(await storedBalance(), new Decimal(before).minus(STAKE).toFixed(8), "balance after a duplicate deal");
    const { rows } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM blackjack_hands");
    expect(rows[0]!.n).toBe(1);
    const { rows: bets } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM bets");
    expect(bets[0]!.n).toBe(1);
  }, 60_000);

  it("settles a hand once when two stands arrive together, and pays once", async () => {
    const opening = findSeed((o) => {
      if (isNatural(o.player) || isNatural(o.dealer)) return false;
      const played = playDealer(o.dealer, o.deck, 4);
      return resolveStand(o.player, played.dealerCards).result === "won";
    }, "a hand the player wins on a stand");
    await seedServer(opening.seed);
    const before = await storedBalance();

    const dealt = await deal(`bj-${randomUUID()}`);
    expect(dealt.status).toBe(200);
    const hand = view(dealt.body);
    const afterDeal = await storedBalance();

    const [a, b] = await Promise.all([stand(hand.id), stand(hand.id)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    // exactly one request settled; the other is a replay of the settled hand
    const replays = [a.body, b.body].map((b2) => Boolean(b2.data?.replay));
    expect(replays.filter(Boolean)).toHaveLength(1);

    const expectedPayout = new Decimal(STAKE).times(2).toFixed(8);
    expectMoney(await storedBalance(), new Decimal(afterDeal).plus(expectedPayout).toFixed(8), "balance after a double stand");
    expectMoney(await storedBalance(), new Decimal(before).minus(STAKE).plus(expectedPayout).toFixed(8), "balance vs. one stake");

    const { rows } = await gamePool.query<{ payout_delivered: boolean; payout: string }>(
      "SELECT payout_delivered, payout::text AS payout FROM blackjack_hands WHERE id = $1",
      [hand.id],
    );
    expect(rows[0]!.payout_delivered).toBe(true);
    expectMoney(rows[0]!.payout, expectedPayout, "stored payout");

    expect(published.filter((e) => e.type === "bet.settled")).toHaveLength(1);
  }, 60_000);

  it("takes nothing for a stake the wallet cannot cover", async () => {
    await seedServer(findSeed((o) => !isNatural(o.player), "any opening").seed);
    const before = await storedBalance();

    const refused = await deal(`bj-${randomUUID()}`, "99999.00000000");
    expect(refused.status).toBe(422);
    expect(refused.body.error?.code).toBe("INSUFFICIENT_FUNDS");
    expectMoney(await storedBalance(), before, "balance after a refused deal");
    const { rows } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM blackjack_hands");
    expect(rows[0]!.n).toBe(0);
  }, 60_000);

  it("refuses a caller who is not the player in the body", async () => {
    await seedServer(findSeed((o) => !isNatural(o.player), "any opening").seed);
    const before = await storedBalance();

    const refused = await post(
      "/v1/games/blackjack/hands",
      { userId: USER, amount: STAKE, idempotencyKey: `bj-${randomUUID()}` },
      OTHER,
    );
    expect(refused.status).toBe(403);
    expectMoney(await storedBalance(), before, "balance after a refused caller");
    const { rows } = await gamePool.query<{ n: number }>("SELECT count(*)::int AS n FROM blackjack_hands");
    expect(rows[0]!.n).toBe(0);
  }, 60_000);

  it("hides the hole card on a read and refuses another player's hand", async () => {
    await seedServer(findSeed((o) => !isNatural(o.player) && !isNatural(o.dealer), "any opening").seed);
    const dealt = await deal(`bj-${randomUUID()}`);
    const hand = view(dealt.body);

    const read = await fetch(`${gameUrl}/v1/games/blackjack/hands/${hand.id}`, {
      headers: { "x-user-id": USER },
    });
    expect(read.status).toBe(200);
    const mine = ((await read.json()) as { data: { hand: HandView } }).data.hand;
    expect(mine.dealerCards[1]).toEqual({ hidden: true });
    expect(mine.dealerTotal).toBeLessThan(12);

    const theirs = await fetch(`${gameUrl}/v1/games/blackjack/hands/${hand.id}`, {
      headers: { "x-user-id": OTHER },
    });
    expect(theirs.status).toBe(403);
  }, 60_000);
});
