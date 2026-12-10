import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { gameEnvSchema, type GameEnv } from "../src/env.js";
import { buildGameService } from "../src/app.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import {
  CrashRoundEngine,
  type RoundEngineConfig,
  ROUND_CURRENT_KEY,
  ROUND_BETS_KEY,
  ROUND_EXPOSURE_KEY,
  LEADER_LOCK_KEY,
} from "../src/engine.js";
import { serverSeedHash } from "@gp/shared-types";

const env: GameEnv = gameEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DATABASE_URL: "postgres://gp:gp_dev_password@localhost:5432/gp",
  WALLET_URL: "http://localhost:3002",
});

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

const ENGINE_CONFIG: RoundEngineConfig = {
  gameCode: "crash",
  bettingWindowMs: 5000,
  tickIntervalMs: 100,
  houseEdge: 0.01,
  minBet: "1",
  maxBet: "1000000",
  maxPayout: "1000000",
  gapMs: 100,
};

const USER_ID = "00000000-0000-4000-8000-000000000001";

async function seedRunningRound(redis: TypeRedis, repo: FakeGameRepository) {
  const seed = await repo.createServerSeed(randomUUID().replace(/-/g, ""));
  await redis.hset(ROUND_CURRENT_KEY, {
    roundId: "10101010-0000-4000-8000-000000000001",
    game: "crash",
    status: "running",
    roundNumber: "1",
    serverSeedHash: seed.seedHash,
    startsAt: "",
    startedAt: new Date().toISOString(),
    crashPoint: "10000",
    multiplier: "1",
  });
}

describe("game-service routes", () => {
  let repo: FakeGameRepository;
  let redis: TypeRedis;
  let wallet: FakeWalletClient;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;

  beforeEach(async () => {
    repo = new FakeGameRepository();
    redis = makeRedis();
    await redis.flushall();
    wallet = new FakeWalletClient();
    published = [];
  });

  const buildApp = async (w: FakeWalletClient | null = null) => {
    const realWallet = w ?? new FakeWalletClient();
    const engine = new CrashRoundEngine({ repo, redis, config: ENGINE_CONFIG, wallet: realWallet, publish: async (t, p) => { published.push({ type: t, payload: p }); return { streamKey: "events:" + t, id: "1" }; } });
    const app = await buildGameService({ env, repo, redis, engine, wallet: realWallet, publish: async (t, p) => { published.push({ type: t, payload: p }); return { streamKey: "events:" + t, id: "1" }; } });
    return { app, engine };
  };

  const svc = { "x-service-token": env.SERVICE_TOKEN };
  const auth = { "x-user-id": USER_ID };
  const seed = "aa".repeat(32);

  it("health is public and ok", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    await app.close();
  });

  it("GET /v1/games lists crash and slot", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/games" });
    expect(res.statusCode).toBe(200);
    // mirrors production seeds: 001_game ('crash') + 003_register_slot ('slot')
    expect(res.json().data.items).toEqual([
      { id: 1, code: "crash", name: "Crash", enabled: true },
      { id: 2, code: "slot", name: "Reel Slots", enabled: true },
    ]);
    await app.close();
  });

  it("GET /v1/games/crash/current returns 404 when no active round", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/current" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("GET /v1/games/crash/current hides the crash point until the round ends", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/current" });
    expect(res.statusCode).toBe(200);
    const state = res.json().data.state;
    expect(state.status).toBe("running");
    expect(state.crashPoint).toBeUndefined();
    expect(state.serverSeedHash).toBe(serverSeedHash(repo.serverSeeds[0]!.seed));
    await app.close();
  });

  it("GET /v1/games/crash/current reveals the crash point once the round crashed", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    await redis.hset(ROUND_CURRENT_KEY, { status: "crashed" });
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/current" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.state.crashPoint).toBe("10000");
    await app.close();
  });

  it("GET /v1/games/crash/rounds returns recent finished rounds newest-first", async () => {
    const { app } = await buildApp();
    const seedId = (await repo.createServerSeed(seed)).id;
    const first = await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "1",
      serverSeedId: seedId,
      seedHash: serverSeedHash(seed),
      clientSeed: seed.slice(0, 8),
      nonce: "1",
      crashPoint: "1.5",
    });
    const second = await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "2",
      serverSeedId: seedId,
      seedHash: serverSeedHash(seed),
      clientSeed: seed.slice(0, 8),
      nonce: "2",
      crashPoint: "2.0",
    });
    await repo.forceRoundStatus(first.id, "settled");
    await repo.forceRoundStatus(second.id, "crashed");
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/rounds?limit=10" });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as Array<{ roundNumber: number; crashPoint: string }>;
    expect(items.length).toBe(2);
    expect(items[0]!.roundNumber).toBe(2);
    expect(items[1]!.roundNumber).toBe(1);
    expect(items.map((r) => r.crashPoint)).toEqual(["2.0", "1.5"]);
    await app.close();
  });

  it("GET /v1/games/crash/rounds never discloses an active round's crash point", async () => {
    const { app } = await buildApp();
    const seedId = (await repo.createServerSeed(seed)).id;
    const active = await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "3",
      serverSeedId: seedId,
      seedHash: serverSeedHash(seed),
      clientSeed: seed.slice(0, 8),
      nonce: "3",
      crashPoint: "10.0",
    });
    await repo.forceRoundStatus(active.id, "running");
    const realList = repo.listRecentRounds.bind(repo);
    repo.listRecentRounds = async (gameId, limit) => [active, ...(await realList(gameId, limit))];
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/rounds?limit=10" });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as Array<Record<string, unknown>>;
    expect(items[0]?.status).toBe("running");
    expect(Object.keys(items[0]!)).not.toContain("crashPoint");
    await app.close();
  });

  it("fairness seeds require auth and return a seed triple", async () => {
    const { app } = await buildApp();
    const unauthorized = await app.inject({ method: "GET", url: "/v1/games/fairness/seeds" });
    expect(unauthorized.statusCode).toBe(401);
    await repo.createServerSeed(seed);
    const res = await app.inject({ method: "GET", url: "/v1/games/fairness/seeds", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.serverSeedHash).toBe(serverSeedHash(seed));
    // the platform's documented default, not a fresh random UUID: the value
    // the fairness endpoint publishes has to be the value the outcome is
    // derived from, or a player cannot reproduce what they were dealt
    expect(res.json().data.clientSeed).toBe("changeme");
    expect(res.json().data.nonce).toBe(0);
    await app.close();
  });

  it("POST fairness/client-seed updates the user client seed", async () => {
    const { app } = await buildApp();
    await repo.createServerSeed(seed);
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/fairness/client-seed",
      headers: auth,
      payload: { clientSeed: "myclientseed42" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.clientSeed).toBe("myclientseed42");
    const bad = await app.inject({
      method: "POST",
      url: "/v1/games/fairness/client-seed",
      headers: auth,
      payload: { clientSeed: "not allowed!" },
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("POST fairness/rotate reveals the previous seed and issues a new one (no active round)", async () => {
    const { app } = await buildApp();
    const old = await repo.createServerSeed(seed);
    const res = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate", headers: auth });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.revealedSeed).toBe(seed);
    expect(data.serverSeedHash).not.toBe(old.seedHash);
    const active = await repo.getActiveServerSeed();
    expect(active?.seed).not.toBe(seed);
    await app.close();
  });

  it("POST fairness/rotate is rejected while a round is active", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    const res = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate", headers: auth });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BET_WINDOW_CLOSED");
    await app.close();
  });

  it("GET fairness/verify returns the seed triple + crash point (revealed only)", async () => {
    const { app } = await buildApp();
    const serverSeed = await repo.createServerSeed(seed);
    const round = await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "7",
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: "roundsalt78",
      nonce: "7",
      crashPoint: "2.25",
    });
    // un-revealed seed → verify shows null server seed
    const before = await app.inject({ method: "GET", url: `/v1/games/fairness/verify/${round.id}` });
    expect(before.json().data.serverSeed).toBeNull();
    expect(before.json().data.serverSeedHash).toBeNull();
    // Staged disclosure: client seed, nonce and outcome are withheld with the
    // seed, because together they reproduce the secret the hash commits to.
    expect(before.json().data.clientSeed).toBeNull();
    expect(before.json().data.nonce).toBeNull();
    expect(before.json().data.crashPoint).toBeNull();
    // revealed → the full verification triple surfaces together
    await repo.revealServerSeed(serverSeed.id);
    const after = await app.inject({ method: "GET", url: `/v1/games/fairness/verify/${round.id}` });
    expect(after.json().data.serverSeed).toBe(seed);
    expect(after.json().data.serverSeedHash).toBe(serverSeed.seedHash);
    expect(after.json().data.clientSeed).toBe("roundsalt78");
    expect(after.json().data.nonce).toBe(7);
    expect(after.json().data.crashPoint).toBe("2.25");
    await app.close();
  });

  it("places a bet in WAITING: debits wallet, records bet, publishes bet.placed", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId: "20202020-0000-4000-8000-000000000001",
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: {
        userId: USER_ID,
        roundId: "20202020-0000-4000-8000-000000000001",
        amount: "10",
        autoCashout: "1.5",
        idempotencyKey: "bet-place-abc-1",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.bet.status).toBe("placed");
    expect(body.bet.amount).toBe("10");
    expect(body.roundNumber).toBe(1);
    expect(body.balance).toBe("90");
    expect(repo.bets.length).toBe(1);
    expect(repo.bets[0]!.idempotencyKey).toBe("bet-place-abc-1");
    expect(repo.bets[0]!.panel).toBe("f");
    // the recorded bet and the published commitment share the seed, which is
    // the whole point of the field
    expect(repo.bets[0]!.clientSeed).toBe("changeme");
    expect(repo.bets[0]!.nonce).toBe("1");
    expect(published.some((e) => e.type === "bet.placed" && e.payload.amount === "10")).toBe(true);
    // exposure tracked
    const exposure = await redis.get("round:20202020-0000-4000-8000-000000000001:exposure");
    expect(exposure).toBe("10");
    await app.close();
  });

  it("persists the requested dual panel with the bet and its event", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "20202020-0000-4000-8000-000000000011";
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: {
        userId: USER_ID,
        roundId,
        amount: "10",
        autoCashout: "1.5",
        panel: "s",
        idempotencyKey: "bet-place-panel-s-1",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.bets[0]!.panel).toBe("s");
    const placed = published.find((e) => e.type === "bet.placed");
    expect(placed?.payload.panel).toBe("s");
    await app.close();
  });

  it("replays the same idempotency key without a second debit", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "20202020-0000-4000-8000-000000000002";
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const payload = {
      userId: USER_ID,
      roundId,
      amount: "10",
      idempotencyKey: "bet-replay-99",
    };
    const first = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.replay).toBe(true);
    expect(repo.bets.length).toBe(1);
    expect(wallet.balances.get(USER_ID)).toBe("90");
    await app.close();
  });

  it("refunds a bet whose round closed while its stake was being debited", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    await repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: "changeme",
      nonce: "1",
      crashPoint: "2",
    });
    // The leader advances the round after the route has read WAITING but
    // before the bet row is written. The status predicate in the INSERT must
    // reject it; a pre-insert read would happily strand the stake.
    repo.onInsertBet = async () => {
      await repo.setRoundStatus(roundId, "running");
    };

    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-late-close-1" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BET_WINDOW_CLOSED");
    expect(repo.bets).toHaveLength(0);
    expect(wallet.balances.get(USER_ID)).toBe("100");
    expect(await redis.get(ROUND_EXPOSURE_KEY(roundId))).toBeNull();
    expect(published.some((e) => e.type === "bet.placed")).toBe(false);
    await app.close();
  });

  it("persists a closed-window refund and never turns a spent debit into a free bet on retry", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" }, { failCredit: true });
    const { app, engine } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    await repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: "changeme",
      nonce: "1",
      crashPoint: "2",
    });
    // The leader starts the round while the wallet debit is in flight: the DB
    // insert is refused and the stake must be refunded durably.
    repo.onInsertBet = async () => {
      await repo.setRoundStatus(roundId, "running");
    };

    const rejected = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-rollback-window" },
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error.code).toBe("BET_WINDOW_CLOSED");
    expect(repo.bets).toHaveLength(0);
    // Debit committed, refund failed: the durable record is the only evidence.
    expect(wallet.balances.get(USER_ID)).toBe("90");
    const rollback = await repo.getBetRollback("bet-rollback-window");
    expect(rollback).toMatchObject({ status: "pending", userId: USER_ID, amount: "10" });
    expect(rollback!.refundKey).toMatch(/^bet-rollback:/);

    wallet.opts.failCredit = false;
    expect(await engine.reconcileBetRefunds()).toBe(true);
    expect(wallet.balances.get(USER_ID)).toBe("100");
    expect((await repo.getBetRollback("bet-rollback-window"))!.status).toBe("refunded");

    // The client retries the same key when the round is waiting again. The
    // wallet would replay its spent debit with a 200; the terminal record must
    // answer first, or this would insert a bet nobody paid for.
    await redis.hset(ROUND_CURRENT_KEY, { status: "waiting" });
    await repo.forceRoundStatus(roundId, "waiting");
    const replay = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-rollback-window" },
    });
    expect(replay.statusCode).toBe(422);
    expect(repo.bets).toHaveLength(0);
    expect(wallet.balances.get(USER_ID)).toBe("100");
    expect(published.some((e) => e.type === "bet.placed")).toBe(false);
    await app.close();
  });

  it("refuses a cash-out before claiming it when the former leader lost the lease", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app, engine } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "10000",
      multiplier: "",
    });
    await repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: "changeme",
      nonce: "1",
      crashPoint: "10000",
    });
    const placed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-lease-fence" },
    });
    expect(placed.statusCode).toBe(200);
    const betId = placed.json().data.bet.id;
    await redis.hset(ROUND_CURRENT_KEY, { status: "running", startedAt: new Date().toISOString(), multiplier: "1" });

    const internals = engine as unknown as {
      leaderFenced: boolean;
      leader: boolean;
      leaderLockValue: string | null;
    };
    internals.leaderFenced = true;
    internals.leader = true;
    internals.leaderLockValue = "old-lease";
    await redis.set(LEADER_LOCK_KEY, "new-lease");

    const cashout = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(cashout.statusCode).toBe(500);
    expect((await repo.getBet(betId))!.status).toBe("placed");
    expect(wallet.balances.get(USER_ID)).toBe("90");
    expect(published.some((e) => e.type === "bet.settled")).toBe(false);
    await app.close();
  });

  it("repairs a replayed placed bet in the live round without double-counting exposure", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const payload = { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-replay-repair-1" };
    const first = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(first.statusCode).toBe(200);
    const betId = first.json().data.bet.id as string;

    // Simulate a worker that recorded the bet but lost the Redis fan-out.
    await redis.hdel(ROUND_BETS_KEY(roundId), betId);
    await redis.set(ROUND_EXPOSURE_KEY(roundId), "0");

    const replay = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(replay.json().data.replay).toBe(true);
    expect(await redis.hget(ROUND_BETS_KEY(roundId), betId)).not.toBeNull();
    expect(await redis.get(ROUND_EXPOSURE_KEY(roundId))).toBe("10");

    // A third copy of the same request must not add the stake a second time.
    await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(await redis.get(ROUND_EXPOSURE_KEY(roundId))).toBe("10");
    expect(wallet.balances.get(USER_ID)).toBe("90");
    await app.close();
  });

  it("returns the recorded outcome for a replay on a settled round instead of reviving the bet", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const payload = { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-replay-settled-1" };
    const first = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    const betId = first.json().data.bet.id as string;
    await repo.setBetLost(betId);
    await redis.hset(ROUND_CURRENT_KEY, { status: "crashed" });
    await redis.hdel(ROUND_BETS_KEY(roundId), betId);
    await redis.set(ROUND_EXPOSURE_KEY(roundId), "0");

    const replay = await app.inject({ method: "POST", url: "/internal/bets/place", headers: svc, payload });
    expect(replay.json().data.bet.status).toBe("lost");
    expect(await redis.hget(ROUND_BETS_KEY(roundId), betId)).toBeNull();
    expect(await redis.get(ROUND_EXPOSURE_KEY(roundId))).toBe("0");
    await app.close();
  });

  it("returns the stake when the bet cannot be recorded, rather than stranding it", async () => {
    /**
     * The gap this closes: the stake is debited into escrow *before* the bet row is
     * written, so an insert that fails for a real reason left the player's money held
     * against a bet that did not exist. There is no sweeper to find that -- the failure
     * was "logged loudly for reconciliation", which is a log line, not a mechanism.
     *
     * So the handler returns the stake itself. The refund is keyed off the same client
     * idempotency key, which makes it replayable: it cannot double-refund, and a retry
     * with that key is refused rather than quietly taking a second stake.
     */
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "20202020-0000-4000-8000-0000000000ff";
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });

    repo.failInserts = true;
    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-insert-fail-1" },
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    // no bet was recorded...
    expect(repo.bets.length).toBe(0);
    // ...so the money is not still held. The whole stake, because nothing happened.
    expect(wallet.balances.get(USER_ID)).toBe("100");
    // and the exposure was never taken, since the bet never went live
    expect(await redis.get(`round:${roundId}:exposure`)).toBeNull();
    // nothing was announced either
    expect(published.some((e) => e.type === "bet.placed")).toBe(false);

    // a retry under the same key must not take a second stake: the debit key is spent
    // and there is no bet to replay, so it is refused rather than quietly charged
    const retry = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-insert-fail-1" },
    });
    expect(retry.statusCode).toBeGreaterThanOrEqual(400);
    expect(wallet.balances.get(USER_ID)).toBe("100");
    await app.close();
  });

  it("rejects placing a bet when the round is not WAITING", async () => {
    const { app } = await buildApp();
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: "",
      startedAt: new Date().toISOString(),
      crashPoint: "10000",
      multiplier: "1",
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-close-1" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BET_WINDOW_CLOSED");
    await app.close();
  });

  it("rejects bets outside min/max", async () => {
    const { app } = await buildApp();
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    await repo.setConfig("max_bet", "100");
    const tooBig = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "500", idempotencyKey: "bet-toobig-1" },
    });
    expect(tooBig.statusCode).toBe(422);
    expect(tooBig.json().error.code).toBe("BET_LIMIT");
    const badAuto = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", autoCashout: "0.5", idempotencyKey: "bet-badauto-1" },
    });
    expect(badAuto.statusCode).toBe(422);
    await app.close();
  });

  it("returns INSUFFICIENT_FUNDS when the wallet cannot cover the bet", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "5" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-broke-1" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INSUFFICIENT_FUNDS");
    expect(repo.bets.length).toBe(0);
    await app.close();
  });

  it("cashes out a running bet: pays amount × multiplier via wallet credit", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "30303030-0000-4000-8000-000000000001";
    const startedAt = new Date().toISOString();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: startedAt,
      startedAt: "",
      crashPoint: "10000",
      multiplier: "",
    });
    const placed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "100", idempotencyKey: "bet-cashout-1" },
    });
    expect(placed.statusCode).toBe(200);
    const betId = placed.json().data.bet.id;
    // advance the live round into RUNNING so cashout is allowed
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: "",
      startedAt,
      crashPoint: "10000",
      multiplier: "1",
    });
    const cashout = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(cashout.statusCode).toBe(200);
    const data = cashout.json().data;
    expect(data.payout).toBeDefined();
    expect(data.balance).toBeDefined();
    const bet = await repo.getBet(betId);
    expect(bet?.status).toBe("cashed_out");
    expect(bet?.payout).toBe("100");
    expect(bet!.cashoutMultiplier).toBe("1");
    expect(published.some((e) => e.type === "bet.settled" && e.payload.status === "cashed_out")).toBe(true);
    await app.close();
  });

  it("an ambiguous Wallet failure does not release or recompute a paid claim", async () => {
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    await seedRunningRound(redis, repo);
    const betId = randomUUID();
    await repo.insertBet({
      id: betId,
      userId: USER_ID,
      roundId: "10101010-0000-4000-8000-000000000001",
      gameId: 1,
      amount: "10",
      autoCashout: null,
      clientSeed: "client",
      nonce: "1",
      idempotencyKey: `ambiguous-${betId}`,
    });

    const originalCredit = wallet.credit.bind(wallet);
    let firstAttempt = true;
    const calls: Array<{ amount: string; idempotencyKey: string }> = [];
    wallet.credit = async (input) => {
      calls.push({ amount: input.amount, idempotencyKey: input.idempotencyKey });
      if (firstAttempt) {
        firstAttempt = false;
        await originalCredit(input); // Wallet committed, response failed
        return { ok: false, balance: null, code: "WALLET_UNAVAILABLE", message: "response lost" };
      }
      return originalCredit(input);
    };

    const failedResponse = await app.inject({ method: "POST", url: `/internal/bets/${betId}/cashout`, headers: svc, payload: { userId: USER_ID } });
    expect(failedResponse.statusCode).toBe(500);
    const claimed = repo.bets.find((b) => b.id === betId)!;
    expect(claimed.status).toBe("cashed_out");
    expect(claimed.cashoutMultiplier).not.toBeNull();
    expect(claimed.payout).not.toBe("0.00000000");
    const original = { multiplier: claimed.cashoutMultiplier, payout: claimed.payout };

    const retry = await app.inject({ method: "POST", url: `/internal/bets/${betId}/cashout`, headers: svc, payload: { userId: USER_ID } });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data).toMatchObject({ multiplier: original.multiplier, payout: original.payout });
    expect(calls[0]?.amount).toBe(original.payout);
    expect(calls[1]?.amount).toBe(original.payout);
    expect(calls[0]?.idempotencyKey).toBe(`cashout:${betId}`);
    expect(calls[1]?.idempotencyKey).toBe(`cashout:${betId}`);
    expect(wallet.ledger.filter((e) => e.idempotencyKey === `cashout:${betId}`)).toHaveLength(1);
    await app.close();
  });

  it("recovers an ambiguous paid cash-out with original multiplier/payout under the same key", async () => {
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const betId = randomUUID();
    const roundId = randomUUID();
    await repo.insertBet({
      id: betId,
      userId: USER_ID,
      roundId,
      gameId: 1,
      amount: "10",
      autoCashout: null,
      clientSeed: "client",
      nonce: "1",
      idempotencyKey: `recovery-${betId}`,
    });

    // Simulate Wallet committing original payout but Game receiving `ok=false`.
    // No `releaseBetCashout` is called; claim keeps the original server claim.
    await wallet.credit({ userId: USER_ID, amount: "14.12", type: "payout", idempotencyKey: `cashout:${betId}` });
    const claimed = repo.bets.find((b) => b.id === betId)!;
    claimed.status = "cashed_out";
    claimed.cashoutMultiplier = "1.412";
    claimed.payout = "14.12";
    const retryCalls: Array<{ amount: string; idempotencyKey: string }> = [];
    const originalCredit = wallet.credit.bind(wallet);
    wallet.credit = async (input) => {
      retryCalls.push({ amount: input.amount, idempotencyKey: input.idempotencyKey });
      return originalCredit(input);
    };

    const retry = await app.inject({ method: "POST", url: `/internal/bets/${betId}/cashout`, headers: svc, payload: { userId: USER_ID } });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data).toMatchObject({ multiplier: "1.412", payout: "14.12" });
    expect(retryCalls).toEqual([{ amount: "14.12", idempotencyKey: `cashout:${betId}` }]);
    expect(wallet.ledger.filter((e) => e.idempotencyKey === `cashout:${betId}`)).toHaveLength(1);
    expect(published.filter((e) => e.type === "bet.settled" && e.payload.betId === betId)[0]?.payload).toMatchObject({
      multiplier: "1.412",
      payout: "14.12",
    });
    await app.close();
  });

  it("cannot cash out a bet from an earlier round at the current round's multiplier", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const firstRound = randomUUID();
    const secondRound = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId: firstRound,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date().toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const placed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId: firstRound, amount: "10", idempotencyKey: "stale-bet-1" },
    });
    expect(placed.statusCode).toBe(200);
    const betId = placed.json().data.bet.id;

    // the first round crashed and a new one is running; the old bet is still `placed`
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId: secondRound,
      game: "crash",
      status: "running",
      roundNumber: "2",
      serverSeedHash: serverSeed.seedHash,
      startsAt: "",
      startedAt: new Date().toISOString(),
      crashPoint: "1.2",
      multiplier: "1.1",
    });
    const stale = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(stale.statusCode).toBe(422);
    expect((await repo.getBet(betId))?.status).toBe("placed");
    expect(published.some((e) => e.type === "bet.settled")).toBe(false);

    // the database predicate enforces the same binding even if the HTTP check is skipped
    expect(await repo.claimBetCashout(betId, "1.1", "11", secondRound)).toBeNull();
    expect((await repo.getBet(betId))?.status).toBe("placed");
    await app.close();
  });

  it("forbids cashing out another user's bet", async () => {
    const { app } = await buildApp(new FakeWalletClient({ [USER_ID]: "100" }));
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "10101010-0000-4000-8000-000000000001";
    const startedAt = new Date().toISOString();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: startedAt,
      startedAt: "",
      crashPoint: "10000",
      multiplier: "",
    });
    const placed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: `bet-other-${Date.now()}` },
    });
    expect(placed.statusCode).toBe(200);
    const betId = placed.json().data.bet.id;
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: "",
      startedAt,
      crashPoint: "10000",
      multiplier: "1",
    });
    const res = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: OTHER() },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    await app.close();
  });

  it("cancels a WAITING bet and refunds the wallet", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "40404040-0000-4000-8000-000000000001";
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId,
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      serverSeedHash: serverSeed.seedHash,
      startsAt: new Date(Date.now() + 5000).toISOString(),
      startedAt: "",
      crashPoint: "2",
      multiplier: "",
    });
    const placed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "25", idempotencyKey: "bet-cancel-1" },
    });
    const betId = placed.json().data.bet.id;
    const cancel = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cancel`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(cancel.statusCode).toBe(200);
    const bet = await repo.getBet(betId);
    expect(bet?.status).toBe("cancelled");
    expect(wallet.balances.get(USER_ID)).toBe("100");
    const exposure = await redis.get(`round:${roundId}:exposure`);
    expect(exposure).toBe("0");
    await app.close();
  });

  it("internal routes reject a bad service token; public routes reject missing x-user-id", async () => {
    const { app } = await buildApp();
    const bad = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: { "x-service-token": "wrong" },
      payload: { userId: USER_ID, roundId: randomUUID(), amount: "10", idempotencyKey: "x" },
    });
    expect(bad.statusCode).toBe(401);
    const noAuthSeed = await app.inject({ method: "GET", url: "/v1/games/fairness/seeds" });
    expect(noAuthSeed.statusCode).toBe(401);
    await app.close();
  });

  it("GET /internal/stats/live returns current round + exposure", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const res = await app.inject({ method: "GET", url: "/internal/stats/live", headers: svc });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("running");
    expect(res.json().data.totalExposure).toBe("0");
    // the secret outcome is not needed for risk decisions; never fan it out
    expect(res.json().data.crashPoint).toBeUndefined();
    await app.close();
  });
});

function OTHER(): string {
  return "99999999-0000-4000-8000-000000000099";
}