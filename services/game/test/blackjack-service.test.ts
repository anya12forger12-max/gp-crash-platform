import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";

type TypeRedis = Redis;

import { buildGameService } from "../src/app.js";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import { createCrashAdapter, GameRegistry } from "../src/engines/index.js";
import { gameEnvSchema } from "../src/env.js";
import {
  cardFromIndex,
  dealInitialHands,
  deriveDeck,
  handValue,
  isNatural,
  playDealer,
  type InitialDeal,
} from "../src/blackjack.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import type { ServerSeedRow } from "../src/repo.js";

/**
 * Blackjack through the service, at the money boundary.
 *
 * The rules module is tested in isolation; what these cover is everything that
 * can only go wrong around it: a stake debited twice, a hand that settles twice,
 * a hole card leaked before the player acts, a win recorded in history that the
 * wallet never paid. Every test therefore drives the real routes and reads the
 * fake wallet's ledger rather than trusting the response body.
 *
 * Hands are chosen by searching for a server seed whose derived shoe produces the
 * opening deal a test needs. The shoe is a pure function of the seed triple, so
 * this is deterministic and also proves the deal really comes from the commitment
 * rather than being invented per request.
 */

const env = gameEnvSchema.parse({
  NODE_ENV: "test",
  PORT: "3003",
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "game-test-service-token-99",
  WALLET_URL: "http://wallet:3002",
  LOG_LEVEL: "error",
});

const CONFIG: RoundEngineConfig = {
  gameCode: "crash",
  bettingWindowMs: 5000,
  tickIntervalMs: 100,
  houseEdge: 0.01,
  minBet: "1",
  maxBet: "1000000",
  maxPayout: "1000000",
  gapMs: 100,
};

const USER = "00000000-0000-4000-8000-00000000abcd";
const OTHER = "00000000-0000-4000-8000-00000000beef";
const AMOUNT = "10";
const CLIENT_SEED = "changeme";
const FIRST_NONCE = 1;

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

interface Built {
  app: Awaited<ReturnType<typeof buildGameService>>;
  wallet: FakeWalletClient;
  published: Array<{ type: string; payload: Record<string, unknown> }>;
  repo: FakeGameRepository;
  seed: ServerSeedRow;
}

async function build(opts: {
  seed?: string;
  balance?: Record<string, string>;
  failCredit?: boolean;
  failCreditTimes?: number;
} = {}): Promise<Built> {
  const repo = new FakeGameRepository();
  // /v1/games reads this table; blackjack is intentionally not in the engine
  // registry (it is not an instant game), so the row is the only way the deal
  // route can resolve a game_id in a test
  repo.games.push({ id: 4, code: "blackjack", name: "Blackjack", enabled: true });
  const redis = makeRedis();
  await redis.flushall();
  const wallet = new FakeWalletClient(
    opts.balance ?? { [USER]: "1000.00000000" },
    opts.failCredit ? { failCredit: true } : opts.failCreditTimes !== undefined ? { failCreditTimes: opts.failCreditTimes } : {},
  );
  const published: Built["published"] = [];
  const seed = await repo.createServerSeed(opts.seed ?? "blackjack-test-seed");
  await repo.getOrCreateUserSeed(USER, seed.id, CLIENT_SEED, "0");
  const engine = new CrashRoundEngine({
    repo,
    redis,
    config: CONFIG,
    wallet,
    publish: async (t, p) => {
      published.push({ type: t, payload: p });
      return { streamKey: "events:" + t, id: "1" };
    },
  });
  const publish = async (t: string, p: Record<string, unknown>) => {
    published.push({ type: t, payload: p });
    return { streamKey: "events:" + t, id: "1" };
  };
  const app = await buildGameService({
    env,
    repo,
    redis: redis as never,
    engine,
    wallet,
    publish: publish as never,
    registry: new GameRegistry().register(createCrashAdapter()),
  });
  return { app, wallet, published, repo, seed };
}

interface Cand {
  seed: string;
  deck: number[];
  player: number[];
  dealer: number[];
  playerTotal: number;
  dealerFinal: number[];
  dealerTotal: number;
  deckIndex: number;
}

let POOL: Cand[] | null = null;

/**
 * A pool of deterministic opening deals, one per candidate seed.
 *
 * Computing the dealer's play too means each finder describes a complete hand
 * ("the player is higher") rather than a guess about the cards.
 */
function pool(): Cand[] {
  if (POOL) return POOL;
  const out: Cand[] = [];
  for (let i = 0; i < 4000; i++) {
    const seed = `bj-seed-${i}`;
    const deck = deriveDeck(seed, CLIENT_SEED, FIRST_NONCE);
    const dealt: InitialDeal = dealInitialHands(deck);
    const played = playDealer(dealt.dealerCards, deck, dealt.deckIndex);
    out.push({
      seed,
      deck,
      player: dealt.playerCards,
      dealer: dealt.dealerCards,
      playerTotal: handValue(dealt.playerCards).total,
      dealerFinal: played.dealerCards,
      dealerTotal: handValue(played.dealerCards).total,
      deckIndex: dealt.deckIndex,
    });
  }
  POOL = out;
  return out;
}

function find(predicate: (c: Cand) => boolean, label: string): Cand {
  const candidate = pool().find(predicate);
  if (!candidate) throw new Error(`no deterministic hand found for: ${label}`);
  return candidate;
}

const naturalDeal = () =>
  find(
    (c) => isNatural(c.player) && !isNatural(c.dealer),
    "player natural, dealer not",
  );

const openDeal = () =>
  find(
    (c) => !isNatural(c.player) && !isNatural(c.dealer),
    "neither side natural",
  );

const winningStand = () =>
  find(
    (c) => !isNatural(c.player) && c.playerTotal >= 18 && c.playerTotal <= 21 && c.dealerTotal < c.playerTotal,
    "player stands higher",
  );

const pushingStand = () =>
  find(
    (c) => !isNatural(c.player) && c.playerTotal >= 18 && c.playerTotal <= 21 && c.dealerTotal === c.playerTotal,
    "player and dealer push",
  );

const losingStand = () =>
  find(
    (c) => c.playerTotal >= 12 && c.playerTotal <= 16 && c.dealerTotal > c.playerTotal && c.dealerTotal <= 21,
    "dealer stands higher",
  );

const dealerMadeSeventeen = () =>
  find(
    (c) => c.dealer.length === 2 && handValue(c.dealer).total === 17 && c.playerTotal <= 16,
    "dealer is dealt 17 against a lower player",
  );

const bustsOnHit = () =>
  find(
    (c) =>
      c.playerTotal >= 12 &&
      c.playerTotal <= 16 &&
      handValue([...c.player, c.deck[4]!]).total > 21,
    "next card busts the player",
  );

const hitWithoutBust = () =>
  find(
    (c) =>
      c.playerTotal >= 8 &&
      c.playerTotal <= 15 &&
      handValue([...c.player, c.deck[4]!]).total <= 21,
    "next card does not bust the player",
  );

interface HandView {
  id: string;
  betId: string;
  amount: string;
  status: "player_turn" | "settled";
  playerCards: Array<{ rank: string; suit: string; value: number } | { hidden: true }>;
  dealerCards: Array<{ rank: string; suit: string; value: number } | { hidden: true }>;
  playerTotal: number;
  dealerTotal: number;
  result: "won" | "lost" | "push" | null;
  multiplier: string | null;
  payout: string;
  payoutDelivered: boolean;
}

interface DealBody {
  hand: HandView;
  balance?: string | null;
  replay: boolean;
  outcome?: { status: string; multiplier: string; payout: string; detail: Record<string, unknown> };
  payoutDelivered?: boolean;
}

interface SettleBody {
  hand: HandView;
  outcome: { status: string; multiplier: string; payout: string; detail: Record<string, unknown> };
  balance: string | null;
  payoutDelivered: boolean;
  replay: boolean;
}

function headers(userId = USER): Record<string, string> {
  return { "x-user-id": userId, "content-type": "application/json" };
}

async function deal(
  built: Built,
  opts: { key?: string; userId?: string; amount?: string; header?: string | null; idempotencyHeader?: string } = {},
) {
  const key = opts.key ?? randomUUID();
  const userId = opts.userId ?? USER;
  const headersOut = headers(userId);
  if (opts.header === null) delete headersOut["x-user-id"];
  else if (opts.header !== undefined) headersOut["x-user-id"] = opts.header;
  if (opts.idempotencyHeader) headersOut["idempotency-key"] = opts.idempotencyHeader;
  const res = await built.app.inject({
    method: "POST",
    url: "/v1/games/blackjack/hands",
    headers: headersOut,
    payload: { userId, amount: opts.amount ?? AMOUNT, idempotencyKey: key },
  });
  return { res, body: res.json() as { success?: boolean; data?: DealBody; error?: { code: string } }, key };
}

async function hit(built: Built, id: string, userId = USER) {
  const res = await built.app.inject({ method: "POST", url: `/v1/games/blackjack/hands/${id}/hit`, headers: headers(userId), payload: {} });
  return { res, body: res.json() as { success?: boolean; data?: SettleBody & { replay: boolean }; error?: { code: string } } };
}

async function stand(built: Built, id: string, userId = USER) {
  const res = await built.app.inject({ method: "POST", url: `/v1/games/blackjack/hands/${id}/stand`, headers: headers(userId), payload: {} });
  return { res, body: res.json() as { success?: boolean; data?: SettleBody; error?: { code: string } } };
}

const debits = (wallet: FakeWalletClient, userId = USER) =>
  wallet.ledger.filter((e) => e.userId === userId && e.type === "bet");
const credits = (wallet: FakeWalletClient, userId = USER) =>
  wallet.ledger.filter((e) => e.userId === userId && (e.type === "payout" || e.type === "bet_refund"));

describe("dealing a blackjack hand", () => {
  it("debits the stake once, records the bet and hides the dealer's hole card", async () => {
    const candidate = openDeal();
    const built = await build({ seed: candidate.seed });

    const { res, body, key } = await deal(built);
    expect(res.statusCode).toBe(200);
    expect(body.success).toBe(true);
    const data = body.data!;

    expect(data.hand.status).toBe("player_turn");
    expect(data.hand.amount).toBe("10.00000000");
    expect(Number(data.balance)).toBe(990);
    expect(debits(built.wallet)).toHaveLength(1);
    expect(Number(debits(built.wallet)[0]?.amount)).toBe(10);

    // the dealt cards are the shoe derived from the recorded commitment
    expect(data.hand.playerCards).toEqual(candidate.player.map(cardFromIndex));
    expect(data.hand.playerTotal).toBe(candidate.playerTotal);
    // only the up-card is visible, and the total counts only what is visible
    expect(data.hand.dealerCards).toHaveLength(2);
    expect(data.hand.dealerCards[1]).toEqual({ hidden: true });
    expect(data.hand.dealerTotal).toBe(handValue([candidate.dealer[0]!]).total);

    // the bet row is the ledger record, the hand row is the game state
    const bets = built.repo.bets;
    expect(bets).toHaveLength(1);
    expect(bets[0]?.id).toBe(data.hand.betId);
    expect(bets[0]?.status).toBe("placed");
    expect(data.hand.id).toBeTruthy();

    const handRow = await built.repo.getBlackjackHand(data.hand.id);
    expect(handRow).not.toBeNull();
    expect(handRow!.idempotencyKey).toBe(key);
    expect(handRow!.gameId).toBe(4);
    expect(handRow!.payoutDelivered).toBe(false);
    // the hand was recorded against a round of its own game, created on demand
    expect(handRow!.roundId).toBe(bets[0]?.roundId);
    expect(built.repo.rounds.some((r) => r.id === handRow!.roundId && r.gameId === 4)).toBe(true);

    expect(debits(built.wallet)[0]?.idempotencyKey).toBe(`bet:${data.hand.betId}`);
  });

  it("replays a retried deal instead of taking a second stake", async () => {
    const built = await build({ seed: openDeal().seed });
    const key = randomUUID();

    const first = await deal(built, { key });
    const second = await deal(built, { key });

    expect(first.res.statusCode).toBe(200);
    expect(second.res.statusCode).toBe(200);
    expect(second.body.data?.replay).toBe(true);
    expect(second.body.data?.hand.id).toBe(first.body.data?.hand.id);
    // one stake, one hand -- the retry did not deal a new shoe
    expect(debits(built.wallet)).toHaveLength(1);
    expect(built.repo.bets).toHaveLength(1);
    expect(built.repo.blackjackHands).toHaveLength(1);
    expect(Number(built.wallet.balances.get(USER))).toBe(990);
  });

  it("does not replay another player's hand when the idempotency key is reused", async () => {
    const built = await build({
      seed: openDeal().seed,
      balance: { [USER]: "1000.00000000", [OTHER]: "1000.00000000" },
    });
    const key = randomUUID();
    const first = await deal(built, { key });
    const second = await deal(built, { key, userId: OTHER, idempotencyHeader: key });

    expect(first.res.statusCode).toBe(200);
    // The collision is refused, never rewarded with the first player's cards.
    expect(second.res.statusCode).toBe(409);
    expect(second.body.error?.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(built.repo.blackjackHands).toHaveLength(1);
    // The second player's debit was rolled back: a rejected deal cannot hold stake.
    expect(debits(built.wallet, OTHER)).toHaveLength(1);
    expect(credits(built.wallet, OTHER)).toHaveLength(1);
    expect(Number(built.wallet.balances.get(OTHER))).toBe(1000);
  });

  it("turns two simultaneous deals with one key into one hand", async () => {
    const built = await build({ seed: openDeal().seed });
    const key = randomUUID();

    const [a, b] = await Promise.all([deal(built, { key }), deal(built, { key })]);

    expect([a.res.statusCode, b.res.statusCode]).toEqual([200, 200]);
    // whichever request lost the wallet race polled for the winner's hand and
    // replayed it rather than answering with a conflict and no hand id
    expect(a.body.data?.hand.id).toBe(b.body.data?.hand.id);
    expect(debits(built.wallet)).toHaveLength(1);
    expect(built.repo.blackjackHands).toHaveLength(1);
  });

  it("refuses to debit a caller that is not the player in the body", async () => {
    const built = await build({ seed: openDeal().seed });
    const { res, body } = await deal(built, { header: OTHER });
    expect(res.statusCode).toBe(403);
    expect(body.error?.code).toBe("FORBIDDEN");
    expect(debits(built.wallet)).toHaveLength(0);
    expect(built.repo.blackjackHands).toHaveLength(0);
  });

  it("requires the gateway identity header", async () => {
    const built = await build({ seed: openDeal().seed });
    const { res } = await deal(built, { header: null });
    expect(res.statusCode).toBe(401);
    expect(debits(built.wallet)).toHaveLength(0);
  });

  it("refuses a stake the wallet cannot cover, without recording a hand", async () => {
    const built = await build({ seed: openDeal().seed, balance: { [USER]: "5.00000000" } });
    const { res, body } = await deal(built);
    expect(res.statusCode).toBe(422);
    expect(body.error?.code).toBe("INSUFFICIENT_FUNDS");
    expect(built.repo.bets).toHaveLength(0);
    expect(built.repo.blackjackHands).toHaveLength(0);
  });

  it("refuses an amount outside the table limits before touching the wallet", async () => {
    const built = await build({ seed: openDeal().seed });
    const { res, body } = await deal(built, { amount: "0.5" });
    expect(res.statusCode).toBe(422);
    expect(body.error?.code).toBe("BET_LIMIT");
    expect(debits(built.wallet)).toHaveLength(0);
  });

  it("hides the hole card when the hand is read back", async () => {
    const built = await build({ seed: openDeal().seed });
    const dealt = await deal(built);
    const res = await built.app.inject({
      method: "GET",
      url: `/v1/games/blackjack/hands/${dealt.body.data!.hand.id}`,
      headers: headers(),
    });
    expect(res.statusCode).toBe(200);
    const view = res.json().data.hand as HandView;
    expect(view.dealerCards[1]).toEqual({ hidden: true });
    expect(view.status).toBe("player_turn");
  });

  it("does not show one player's hand to another caller", async () => {
    const built = await build({ seed: openDeal().seed });
    const dealt = await deal(built);
    const res = await built.app.inject({
      method: "GET",
      url: `/v1/games/blackjack/hands/${dealt.body.data!.hand.id}`,
      headers: headers(OTHER),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("acting on a hand", () => {
  it("draws a card on hit and keeps the hand live", async () => {
    const candidate = hitWithoutBust();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { res, body } = await hit(built, dealt.body.data!.hand.id);
    expect(res.statusCode).toBe(200);
    const data = body.data!;
    expect(data.hand.status).toBe("player_turn");
    expect(data.hand.playerCards).toHaveLength(3);
    expect(data.hand.playerTotal).toBe(handValue([...candidate.player, candidate.deck[4]!]).total);
    // still no money moved: the outcome is not known yet
    expect(credits(built.wallet)).toHaveLength(0);
  });

  it("settles a bust on the hit that caused it, and the dealer never draws", async () => {
    const candidate = bustsOnHit();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { res, body } = await hit(built, dealt.body.data!.hand.id);
    expect(res.statusCode).toBe(200);
    const data = body.data!;
    expect(data.hand.status).toBe("settled");
    expect(data.hand.result).toBe("lost");
    expect(data.hand.playerTotal).toBeGreaterThan(21);
    expect(data.hand.payout).toBe("0.00000000");
    // a bust is paid before the dealer acts, so the dealer still has two cards
    expect(data.hand.dealerCards).toHaveLength(candidate.dealer.length);

    expect(credits(built.wallet)).toHaveLength(0);
    expect(built.repo.bets[0]?.status).toBe("lost");
    expect(built.published.filter((e) => e.type === "bet.settled")).toHaveLength(1);
  });

  it("refuses a hit on a settled hand", async () => {
    const built = await build({ seed: naturalDeal().seed });
    const dealt = await deal(built);
    expect(dealt.body.data?.hand.status).toBe("settled");

    const { res, body } = await hit(built, dealt.body.data!.hand.id);
    expect(res.statusCode).toBe(422);
    expect(body.error?.code).toBe("BET_WINDOW_CLOSED");
  });

  it("lets the dealer stand on 17 rather than hitting soft 17", async () => {
    const candidate = dealerMadeSeventeen();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { body } = await stand(built, dealt.body.data!.hand.id);
    const data = body.data!;
    expect(data.hand.status).toBe("settled");
    // the dealer was dealt 17 and drew nothing; S17 is the rule the paytable assumes
    expect(data.hand.dealerCards).toHaveLength(2);
    expect(data.hand.result).toBe("lost");
    expect(data.outcome.detail.dealerTotal).toBe(17);
  });
});

describe("settling a hand", () => {
  it("pays a natural 3:2 and records it as a won bet", async () => {
    const candidate = naturalDeal();
    const built = await build({ seed: candidate.seed });

    const { res, body } = await deal(built);
    expect(res.statusCode).toBe(200);
    const data = body.data!;

    // the natural is settled by the deal itself: paying it and then letting the
    // player hit would be a certain win they could keep playing
    expect(data.hand.status).toBe("settled");
    expect(data.hand.result).toBe("won");
    expect(data.hand.multiplier).toBe("2.50000000");
    expect(data.hand.payout).toBe("25.00000000");
    expect(data.hand.payoutDelivered).toBe(true);
    expect(data.outcome?.status).toBe("won");
    expect(data.outcome?.payout).toBe("25.00000000");
    expect(Number(data.balance)).toBe(1015);

    const paid = credits(built.wallet);
    expect(paid).toHaveLength(1);
    expect(paid[0]?.type).toBe("payout");
    expect(Number(paid[0]?.amount)).toBe(25);
    expect(built.repo.bets[0]?.status).toBe("cashed_out");
    expect(built.repo.bets[0]?.payout).toBe("25.00000000");

    const events = built.published.filter((e) => e.type === "bet.settled");
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ status: "cashed_out", payout: "25.00000000", won: true });
  });

  it("pays 1:1 when the player stands higher", async () => {
    const candidate = winningStand();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { res, body } = await stand(built, dealt.body.data!.hand.id);
    expect(res.statusCode).toBe(200);
    const data = body.data!;
    expect(data.hand.result).toBe("won");
    expect(data.hand.dealerTotal).toBe(candidate.dealerTotal);
    expect(data.hand.payout).toBe("20.00000000");
    expect(Number(data.balance)).toBe(1010);
    expect(Number(credits(built.wallet)[0]?.amount)).toBe(20);
    expect(built.repo.bets[0]?.status).toBe("cashed_out");
  });

  it("refunds the stake on a push and records the bet as cancelled", async () => {
    const candidate = pushingStand();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { body } = await stand(built, dealt.body.data!.hand.id);
    const data = body.data!;
    expect(data.hand.result).toBe("push");
    expect(data.hand.dealerTotal).toBe(candidate.playerTotal);
    expect(data.hand.payout).toBe("10.00000000");
    expect(Number(data.balance)).toBe(1000);
    // a push returns the stake as a refund, not as a win
    expect(credits(built.wallet)[0]?.type).toBe("bet_refund");
    expect(built.repo.bets[0]?.status).toBe("cancelled");
    const event = built.published.find((e) => e.type === "bet.settled")!;
    expect(event.payload).toMatchObject({ status: "cancelled", payout: "10.00000000" });
  });

  it("keeps the stake on a loss and publishes a valid settlement", async () => {
    const candidate = losingStand();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const { body } = await stand(built, dealt.body.data!.hand.id);
    const data = body.data!;
    expect(data.hand.result).toBe("lost");
    expect(data.hand.payout).toBe("0.00000000");
    expect(credits(built.wallet)).toHaveLength(0);
    expect(Number(built.wallet.balances.get(USER))).toBe(990);
    expect(built.repo.bets[0]?.status).toBe("lost");
    const event = built.published.find((e) => e.type === "bet.settled")!;
    // history drops a settlement without a valid status, so a loss must carry one
    expect(event.payload).toMatchObject({ status: "lost", payout: "0.00000000", won: false });
  });

  it("settles once: a repeated stand replays and cannot pay twice", async () => {
    const candidate = winningStand();
    const built = await build({ seed: candidate.seed });
    const dealt = await deal(built);

    const first = await stand(built, dealt.body.data!.hand.id);
    const second = await stand(built, dealt.body.data!.hand.id);

    expect(first.body.data?.replay).toBe(false);
    expect(second.body.data?.replay).toBe(true);
    expect(second.body.data?.hand.id).toBe(first.body.data?.hand.id);
    expect(second.body.data?.hand.payout).toBe(first.body.data?.hand.payout);
    expect(credits(built.wallet)).toHaveLength(1);
    expect(built.published.filter((e) => e.type === "bet.settled")).toHaveLength(1);
  });

  it("does not pretend a win was paid when the credit fails, and retries it on stand", async () => {
    const built = await build({ seed: naturalDeal().seed, failCredit: true });
    const dealt = await deal(built);

    const data = dealt.body.data!;
    expect(data.hand.status).toBe("settled");
    expect(data.hand.result).toBe("won");
    // the outcome is decided but no money moved: the response must not celebrate
    expect(data.hand.payout).toBe("0.00000000");
    expect(data.hand.payoutDelivered).toBe(false);
    expect(data.payoutDelivered).toBe(false);
    expect(data.outcome?.payout).toBe("0.00000000");
    // the bet stays placed with no payout so history cannot book a phantom win
    expect(built.repo.bets[0]?.status).toBe("placed");
    expect(Number(built.repo.bets[0]?.payout)).toBe(0);
    // No settlement event until the money lands, so the ledger and the
    // metric consumers cannot count an unpaid bet as settled.
    expect(built.published.filter((e) => e.type === "bet.settled")).toHaveLength(0);

    // standing again is the player's only retry surface; it re-attempts the same
    // stable payout key and still reports the truth when the wallet stays down
    const retried = await stand(built, data.hand.id);
    expect(retried.body.data?.replay).toBe(true);
    expect(retried.body.data?.payoutDelivered).toBe(false);
    expect(retried.body.data?.hand.payout).toBe("0.00000000");
    expect(credits(built.wallet)).toHaveLength(0);
    // A failed credit is not a settlement: no bet.settled event may reach the
    // ledger or the envelope-deduped metric consumers yet.
    expect(built.published.filter((e) => e.type === "bet.settled")).toHaveLength(0);
  });

  it("publishes one settlement when a failed payout finally lands", async () => {
    const built = await build({ seed: naturalDeal().seed, failCreditTimes: 3 });
    const dealt = await deal(built);
    const handId = dealt.body.data!.hand.id;
    const betId = dealt.body.data!.hand.betId;

    // The first attempt failed, so no settlement event was published.
    expect(dealt.body.data?.payoutDelivered).toBe(false);
    const events = () => built.published.filter((e) => e.type === "bet.settled");
    expect(events()).toHaveLength(0);

    const retried = await stand(built, handId);
    expect(retried.body.data?.payoutDelivered).toBe(true);
    expect(retried.body.data?.hand.payout).toBe("25.00000000");
    expect(credits(built.wallet)).toHaveLength(1);
    expect(built.repo.bets[0]!.status).toBe("cashed_out");

    // Exactly one event with the real figures: one bet, one count in history
    // and in the envelope-deduped metric consumers.
    expect(events()).toHaveLength(1);
    expect(events()[0]!.payload).toMatchObject({
      betId,
      userId: USER,
      roundId: built.repo.bets[0]!.roundId,
      game: "blackjack",
      amount: "10.00000000",
      multiplier: "2.50000000",
      payout: "25.00000000",
      won: true,
      status: "cashed_out",
      eventId: expect.any(String),
    });
    // A duplicate retry replays the wallet credit but must not publish again.
    const again = await stand(built, handId);
    expect(again.body.data?.replay).toBe(true);
    expect(events()).toHaveLength(1);
  });
});
