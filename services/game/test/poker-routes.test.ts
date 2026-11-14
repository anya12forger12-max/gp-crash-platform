import { describe, it, expect } from "vitest";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";

import { buildGameService } from "../src/app.js";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import { createCrashAdapter, GameRegistry } from "../src/engines/index.js";
import { gameEnvSchema } from "../src/env.js";
import { deriveDeck } from "../src/blackjack.js";
import { compareHands, evaluateHand } from "../src/poker.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import type { ServerSeedRow } from "../src/repo.js";

/**
 * Poker through the service, at the money boundary.
 *
 * The table state machine has its own suite; what can only go wrong around it
 * is the multiplayer *seam*: a stake debited for a post that never commits, a
 * pot paid twice because settlement ran again, a hole card fanned out to the
 * room, a duplicate action taking a second stake for one decision. Every test
 * here therefore drives the real routes and reads the fake wallet's ledger and
 * the repo's bet rows rather than trusting the response body.
 *
 * The shoe is the real HMAC deck, so the showdown test searches for a seed
 * with a decided outcome the same way the blackjack suite does -- the cards
 * are chosen so the payout assertions describe an inevitable hand rather than
 * a sampled one.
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

const ALICE = "00000000-0000-4000-8000-00000000a11e";
const BOB = "00000000-0000-4000-8000-000000000b0b";
const CAROL = "00000000-0000-4000-8000-00000000c0c0";
/** The hand's installment, read from config at deal time. */
const STAKE = "10.00000000";

function makeRedis(): Redis {
  return new RedisMock() as unknown as Redis;
}

function headers(userId: string): Record<string, string> {
  return { "x-user-id": userId, "content-type": "application/json" };
}

interface TableData {
  tableId: string;
  installment: string;
  potAmount: string;
  settled: boolean;
  view: {
    status: "waiting" | "playing" | "showdown" | "complete";
    round: number;
    roundName: string | null;
    handNo: number;
    potChips: number;
    community: number[];
    toAct: string | null;
    seats: Array<{ userId: string; folded: boolean; posts: number; holeCards: number[] | null }>;
    result: Array<{ userId: string; chips: number }> | null;
  };
  replay?: boolean;
  balance?: string | null;
}

interface Body {
  success?: boolean;
  data?: TableData;
  error?: { code: string; message: string };
}

interface Built {
  app: Awaited<ReturnType<typeof buildGameService>>;
  wallet: FakeWalletClient;
  published: Array<{ type: string; payload: Record<string, unknown> }>;
  repo: FakeGameRepository;
  seed: ServerSeedRow;
}

async function build(
  opts: {
    seed?: string;
    balance?: Record<string, string>;
    failCredit?: boolean;
    failCreditTimes?: number;
  } = {},
): Promise<Built> {
  const repo = new FakeGameRepository();
  // poker is not an engine-registry game: the row is how the routes resolve
  // their game_id, and min_bet is the hand's installment
  repo.games.push({ id: 5, code: "poker", name: "Poker", enabled: true });
  repo.config.set("min_bet", STAKE);
  const redis = makeRedis();
  await redis.flushall();
  const wallet = new FakeWalletClient(
    opts.balance ?? { [ALICE]: "1000.00000000", [BOB]: "1000.00000000", [CAROL]: "1000.00000000" },
    opts.failCredit
      ? { failCredit: true }
      : opts.failCreditTimes !== undefined
        ? { failCreditTimes: opts.failCreditTimes }
        : {},
  );
  const published: Built["published"] = [];
  const seed = await repo.createServerSeed(opts.seed ?? "poker-routes-test-seed");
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

async function getTable(built: Built, userId: string): Promise<Body> {
  const res = await built.app.inject({ method: "GET", url: "/v1/games/poker/table", headers: headers(userId) });
  return res.json() as Body;
}

async function join(built: Built, userId: string): Promise<Body> {
  const res = await built.app.inject({
    method: "POST",
    url: "/v1/games/poker/table/join",
    headers: headers(userId),
    payload: { userId },
  });
  return res.json() as Body;
}

async function leave(built: Built, userId: string): Promise<Body> {
  const res = await built.app.inject({
    method: "POST",
    url: "/v1/games/poker/table/leave",
    headers: headers(userId),
    payload: { userId },
  });
  return res.json() as Body;
}

async function deal(built: Built, userId: string): Promise<Body> {
  const res = await built.app.inject({
    method: "POST",
    url: "/v1/games/poker/table/hands",
    headers: headers(userId),
    payload: {},
  });
  return res.json() as Body;
}

async function act(built: Built, userId: string, action: "fold" | "post"): Promise<Body> {
  const res = await built.app.inject({
    method: "POST",
    url: "/v1/games/poker/table/acts",
    headers: headers(userId),
    payload: { userId, action },
  });
  return res.json() as Body;
}

const balanceOf = (built: Built, userId: string): number =>
  Number(built.wallet.balances.get(userId) ?? NaN);
const betsOf = (built: Built, userId: string) => built.repo.bets.filter((b) => b.userId === userId);
const settledEvents = (built: Built, betId: string) =>
  built.published.filter((e) => e.type === "bet.settled" && e.payload.betId === betId);

/** Every wallet movement this suite cares about: nothing may appear from nowhere. */
const totalBalance = (built: Built): number =>
  [ALICE, BOB, CAROL].reduce((sum, id) => sum + balanceOf(built, id), 0);

describe("poker table: seats", () => {
  it("creates the table on first read and seats players once each", async () => {
    const built = await build();

    const first = await getTable(built, ALICE);
    expect(first.success).toBe(true);
    expect(first.data!.tableId).toBeTruthy();
    expect(first.data!.view.status).toBe("waiting");
    expect(first.data!.view.seats).toHaveLength(0);
    expect(first.data!.settled).toBe(false);

    const joined = await join(built, ALICE);
    expect(joined.success).toBe(true);
    expect(joined.data!.view.seats.map((s) => s.userId)).toEqual([ALICE]);
    expect(joined.data!.replay).toBe(false);

    // a duplicate join reaches the state it asked for, so it replays
    const again = await join(built, ALICE);
    expect(again.success).toBe(true);
    expect(again.data!.replay).toBe(true);
    expect(again.data!.view.seats).toHaveLength(1);

    // the body must name the authenticated caller: joining as someone else
    // would seat a player who never asked
    const spoofed = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/join",
      headers: headers(ALICE),
      payload: { userId: BOB },
    });
    expect(spoofed.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

  it("refuses a seat request that does not name a valid identifier", async () => {
    const built = await build();
    const res = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/join",
      headers: headers(ALICE),
      payload: { userId: "not-a-uuid" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("fills to six seats and then refuses, and lets a player stand up between hands", async () => {
    const built = await build();
    const extras = [
      "00000000-0000-4000-8000-810000000000",
      "00000000-0000-4000-8000-820000000000",
      "00000000-0000-4000-8000-830000000000",
      "00000000-0000-4000-8000-840000000000",
      "00000000-0000-4000-8000-850000000000",
    ];
    for (const user of [ALICE, ...extras]) await join(built, user);

    const full = await join(built, BOB);
    expect(full.error?.code).toBe("TABLE_FULL");
    expect(full.error?.message).toContain("6 seats");

    const left = await leave(built, extras[4]!);
    expect(left.success).toBe(true);
    expect(left.data!.view.seats).toHaveLength(5);

    // not being seated is the state leaving asks for
    const again = await leave(built, extras[4]!);
    expect(again.success).toBe(true);
    expect(again.data!.replay).toBe(true);
    expect(again.data!.view.seats).toHaveLength(5);
  });

  it("refuses to seat anyone into a hand that is running", async () => {
    const built = await build();
    await join(built, ALICE);
    await join(built, BOB);
    const dealt = await deal(built, ALICE);
    expect(dealt.data!.view.status).toBe("playing");

    const midHand = await join(built, CAROL);
    expect(midHand.error?.code).toBe("HAND_IN_PROGRESS");
    // a seat with money in the pot cannot simply stand up either
    const stoodUp = await leave(built, BOB);
    expect(stoodUp.error?.code).toBe("HAND_IN_PROGRESS");
  });
});

describe("poker table: dealing", () => {
  it("needs two seated players, and only a seated player may deal", async () => {
    const built = await build();
    await join(built, ALICE);

    const lonely = await deal(built, ALICE);
    expect(lonely.error?.code).toBe("VALIDATION_ERROR");

    await join(built, BOB);
    const stranger = await deal(built, CAROL);
    expect(stranger.error?.code).toBe("NOT_FOUND");
  });

  it("deals a hand each player can only see their own cards of", async () => {
    const built = await build();
    await join(built, ALICE);
    await join(built, BOB);

    const dealt = await deal(built, ALICE);
    expect(dealt.success).toBe(true);
    expect(dealt.data!.view.status).toBe("playing");
    expect(dealt.data!.view.handNo).toBe(1);
    expect(dealt.data!.view.roundName).toBe("pre_flop");
    expect(dealt.data!.view.community).toHaveLength(0);
    expect(dealt.data!.view.toAct).toBe(ALICE);
    // the installment was captured from config at deal time
    expect(dealt.data!.installment).toBe(STAKE);
    expect(dealt.data!.potAmount).toBe("0.00000000");

    const forAlice = (await getTable(built, ALICE)).data!.view;
    expect(forAlice.seats[0]!.holeCards).toHaveLength(2);
    expect(forAlice.seats[1]!.holeCards).toBeNull();

    const forBob = (await getTable(built, BOB)).data!.view;
    expect(forBob.seats[1]!.holeCards).toHaveLength(2);
    expect(forBob.seats[0]!.holeCards).toBeNull();

    // acting before a hand exists is a closed window, not a crash
    const built2 = await build();
    await join(built2, ALICE);
    await join(built2, BOB);
    const early = await act(built2, ALICE, "post");
    expect(early.error?.code).toBe("BET_WINDOW_CLOSED");
  });
});

describe("poker table: acting and money", () => {
  it("takes one stake per post, in seat order, and records each as its own bet", async () => {
    const built = await build();
    await join(built, ALICE);
    await join(built, BOB);
    await deal(built, ALICE);
    const tableId = (await getTable(built, ALICE)).data!.tableId;

    // out of turn is refused before any money moves
    const early = await act(built, BOB, "post");
    expect(early.error?.code).toBe("NOT_YOUR_TURN");
    expect(built.repo.bets).toHaveLength(0);
    expect(balanceOf(built, BOB)).toBe(1000);

    const posted = await act(built, ALICE, "post");
    expect(posted.success).toBe(true);
    expect(Number(posted.data!.balance)).toBe(990);
    expect(posted.data!.view.potChips).toBe(1);
    expect(posted.data!.potAmount).toBe("10.00000000");
    expect(posted.data!.view.toAct).toBe(BOB);

    const [aliceBet] = betsOf(built, ALICE);
    expect(aliceBet).toMatchObject({
      userId: ALICE,
      status: "placed",
      // the deterministic key: table, hand, seat and round -- a duplicate
      // post can only ever collide with itself
      idempotencyKey: `poker-bet:${tableId}:1:${ALICE}:0`,
    });
    // the fake stores toMoney (trailing zeros trimmed); a NUMERIC(20,8)
    // column would return this padded
    expect(Number(aliceBet!.amount)).toBe(Number(STAKE));
    const placed = built.published.find((e) => e.type === "bet.placed");
    expect(placed?.payload).toMatchObject({ betId: aliceBet!.id, userId: ALICE, game: "poker", amount: STAKE });

    // a duplicate of the same decision replays instead of staking twice
    const duplicate = await act(built, ALICE, "post");
    expect(duplicate.success).toBe(true);
    expect(duplicate.data!.replay).toBe(true);
    expect(betsOf(built, ALICE)).toHaveLength(1);
    expect(balanceOf(built, ALICE)).toBe(990);
    const debits = built.wallet.ledger.filter((e) => e.userId === ALICE && e.type === "bet");
    expect(debits).toHaveLength(1);

    const bobPosted = await act(built, BOB, "post");
    expect(bobPosted.success).toBe(true);
    expect(bobPosted.data!.view.roundName).toBe("flop");
    expect(bobPosted.data!.view.potChips).toBe(2);
    expect(bobPosted.data!.potAmount).toBe("20.00000000");
    expect(built.repo.bets).toHaveLength(2);
  });

  it("refuses a stake the wallet will not cover, leaving the table untouched", async () => {
    const built = await build({ balance: { [ALICE]: "1000.00000000", [BOB]: "1000.00000000", [CAROL]: "5.00000000" } });
    // carol takes seat zero, so the hand opens on her turn
    await join(built, CAROL);
    await join(built, ALICE);
    await join(built, BOB);
    await deal(built, ALICE);

    const broke = await act(built, CAROL, "post");
    expect(broke.error?.code).toBe("INSUFFICIENT_FUNDS");
    const view = (await getTable(built, ALICE)).data!;
    expect(view.view.toAct).toBe(CAROL);
    expect(view.view.potChips).toBe(0);
    expect(built.repo.bets).toHaveLength(0);
    expect(balanceOf(built, CAROL)).toBe(5);

    const badAction = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/acts",
      headers: headers(ALICE),
      payload: { userId: ALICE, action: "raise" },
    });
    expect(badAction.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

    const noAuth = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/acts",
      headers: { "content-type": "application/json" },
      payload: { userId: ALICE, action: "post" },
    });
    expect(noAuth.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });
});

describe("poker table: settling", () => {
  /** Two posts and a fold: the fold-out pays the last seat standing the whole pot. */
  async function foldOutHand(built: Built): Promise<Body> {
    await join(built, ALICE);
    await join(built, BOB);
    await deal(built, ALICE);
    await act(built, ALICE, "post");
    await act(built, BOB, "post");
    const folded = await act(built, ALICE, "fold");
    expect(folded.success).toBe(true);
    return folded;
  }

  it("pays a fold-out exactly: two stakes held, one winner, no chip created", async () => {
    const built = await build();
    await foldOutHand(built);

    const after = (await getTable(built, ALICE)).data!;
    expect(after.view.status).toBe("complete");
    expect(after.settled).toBe(true);
    expect(after.view.result).toEqual([{ userId: BOB, chips: 2 }]);

    // alice posted one stake and folded it; bob gets his own stake back plus
    // alice's -- the table's money is unchanged, only redistributed
    expect(balanceOf(built, ALICE)).toBe(990);
    expect(balanceOf(built, BOB)).toBe(1010);
    expect(totalBalance(built)).toBe(3000);

    const [aliceBet] = betsOf(built, ALICE);
    const [bobBet] = betsOf(built, BOB);
    expect(aliceBet).toMatchObject({ status: "lost", payout: "0.00000000", settledAt: expect.any(String) });
    expect(bobBet).toMatchObject({
      status: "cashed_out",
      payout: "20.00000000",
      cashoutMultiplier: "2.00000000",
      settledAt: expect.any(String),
    });

    // one settlement event per bet, each a status history accepts
    expect(settledEvents(built, aliceBet!.id)).toHaveLength(1);
    expect(settledEvents(built, bobBet!.id)).toHaveLength(1);
    for (const e of built.published.filter((p) => p.type === "bet.settled")) {
      expect(["lost", "cashed_out"]).toContain(e.payload.status);
      expect(e.payload.roundId).toBeTruthy();
      expect(e.payload.game).toBe("poker");
      expect(e.payload.amount).toBe(STAKE);
    }
    expect(settledEvents(built, bobBet!.id)[0]!.payload).toMatchObject({
      won: true,
      payout: "20.00000000",
      multiplier: "2.00000000",
    });
  });

  it("keeps a fold-out winner's cards mucked from the other seat", async () => {
    const built = await build();
    await foldOutHand(built);

    // a walk is not a showdown: the winner's cards stay face-down to everyone
    // but their owner
    const forAlice = (await getTable(built, ALICE)).data!.view;
    expect(forAlice.seats[0]!.holeCards).toHaveLength(2);
    expect(forAlice.seats[1]!.holeCards).toBeNull();

    const forBob = (await getTable(built, BOB)).data!.view;
    expect(forBob.seats[1]!.holeCards).toHaveLength(2);
    expect(forBob.seats[0]!.holeCards).toBeNull();
  });

  it("settles a played-out hand at showdown and splits the winner's pot across their posts", async () => {
    // alice (seat zero) wins this deal outright, so the payout is inevitable
    const seed = findShowdownSeed();
    const built = await build({ seed });
    await join(built, ALICE);
    await join(built, BOB);
    await deal(built, ALICE);

    // four rounds of matched installments: eight chips in the pot
    let last: Body | null = null;
    for (let round = 0; round < 4; round++) {
      last = await act(built, ALICE, "post");
      expect(last.success).toBe(true);
      last = await act(built, BOB, "post");
      expect(last.success).toBe(true);
    }

    expect(last!.data!.view.status).toBe("showdown");
    expect(last!.data!.view.potChips).toBe(8);
    expect(last!.data!.settled).toBe(true);
    expect(last!.data!.view.result).toEqual([{ userId: ALICE, chips: 8 }]);

    // alice staked 40 and takes 80; bob staked 40 and takes nothing
    expect(balanceOf(built, ALICE)).toBe(1040);
    expect(balanceOf(built, BOB)).toBe(960);
    expect(totalBalance(built)).toBe(3000);

    // her eight-chip pot is recorded across her four posts: two chips each
    const aliceBets = betsOf(built, ALICE);
    expect(aliceBets).toHaveLength(4);
    for (const bet of aliceBets) {
      expect(bet.status).toBe("cashed_out");
      expect(bet.payout).toBe("20.00000000");
      expect(bet.cashoutMultiplier).toBe("2.00000000");
      expect(settledEvents(built, bet.id)).toHaveLength(1);
    }
    const bobBets = betsOf(built, BOB);
    expect(bobBets).toHaveLength(4);
    for (const bet of bobBets) {
      expect(bet.status).toBe("lost");
      expect(settledEvents(built, bet.id)).toHaveLength(1);
    }
    // eight bets settled, eight settlement events: no double count anywhere
    expect(built.published.filter((e) => e.type === "bet.settled")).toHaveLength(8);

    // at a showdown every hand is public, including to the other seat
    const forBob = (await getTable(built, BOB)).data!.view;
    expect(forBob.seats[0]!.holeCards).toHaveLength(2);
    expect(forBob.seats[1]!.holeCards).toHaveLength(2);
    expect(forBob.community).toHaveLength(5);
  });

  it("refuses to deal the next hand while the previous one still owes a payout", async () => {
    const built = await build({ failCredit: true });
    await foldOutHand(built);

    // the loser's side settled; the winner's credit never landed, so the hand
    // stays visibly unfinished
    const after = (await getTable(built, ALICE)).data!;
    expect(after.settled).toBe(false);
    expect(betsOf(built, ALICE)[0]!.status).toBe("lost");
    expect(betsOf(built, BOB)[0]!.status).toBe("placed");
    expect(balanceOf(built, BOB)).toBe(990);

    const refused = await deal(built, ALICE);
    expect(refused.error?.code).toBe("SERVICE_UNAVAILABLE");
    expect((await getTable(built, ALICE)).data!.view.handNo).toBe(1);
  });

  it("completes a failed settlement on the next read, without paying or publishing twice", async () => {
    const built = await build({ failCreditTimes: 3 });
    // three credit attempts is the whole retry window, and the fold request
    // spends them: the win is unpaid and the hand is handed back unsettled
    const folded = await foldOutHand(built);
    expect(folded.data!.settled).toBe(false);
    const bobBet = betsOf(built, BOB)[0]!;
    expect(bobBet.status).toBe("placed");

    // the read route is the retry surface: it finishes the credit and the
    // claims that never ran
    const retried = (await getTable(built, BOB)).data!;
    expect(retried.settled).toBe(true);
    expect(balanceOf(built, BOB)).toBe(1010);
    expect(totalBalance(built)).toBe(3000);

    // the winner's claim ran once (the first attempt failed before it) and the
    // loser's claim from the failed pass must not publish a second time
    expect(betsOf(built, BOB)[0]!.status).toBe("cashed_out");
    expect(settledEvents(built, bobBet.id)).toHaveLength(1);
    expect(settledEvents(built, betsOf(built, ALICE)[0]!.id)).toHaveLength(1);

    // settling again is a no-op: the marker is already set
    const again = (await getTable(built, BOB)).data!;
    expect(again.settled).toBe(true);
    expect(settledEvents(built, bobBet.id)).toHaveLength(1);
  });
});

interface ShowdownCand {
  seed: string;
  alice: number[];
  bob: number[];
  community: number[];
}

let POOL: ShowdownCand[] | null = null;

/** Deterministic opening deals where seat zero (alice) holds the better hand. */
function pool(): ShowdownCand[] {
  if (POOL) return POOL;
  const out: ShowdownCand[] = [];
  for (let i = 0; i < 3000; i++) {
    const seed = `poker-showdown-${i}`;
    const deck = deriveDeck(seed, "poker-table", 1);
    const alice = [deck[0]!, deck[2]!];
    const bob = [deck[1]!, deck[3]!];
    const community = deck.slice(4, 9);
    const rankA = evaluateHand([...alice, ...community]);
    const rankB = evaluateHand([...bob, ...community]);
    if (compareHands(rankA, rankB) > 0) out.push({ seed, alice, bob, community });
  }
  POOL = out;
  return out;
}

function findShowdownSeed(): string {
  const candidate = pool()[0];
  if (!candidate) throw new Error("no deterministic alice-wins deal found");
  return candidate.seed;
}
