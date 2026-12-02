import { describe, it, expect, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { gameEnvSchema, type GameEnv } from "../src/env.js";
import { buildGameService } from "../src/app.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import { CrashRoundEngine, type RoundEngineConfig, ROUND_CURRENT_KEY, ROUND_BETS_KEY, ROUND_EXPOSURE_KEY, LEADER_LOCK_KEY } from "../src/engine.js";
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

  it("GET /v1/games/rules discloses how-to, theoretical RTP and limits without a token", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/games/rules" });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.game).toBe("crash");
    expect(data.howToPlay.length).toBeGreaterThan(0);
    expect(data.rtp.declared).toBe("99");
    expect(data.rtp.houseEdge).toBe("0.01");
    expect(data.rtp.basis).toMatch(/theoretical/i);
    expect(data.limits.minBet).toBe("1");
    expect(data.limits.maxBet).toBe("1000000");
    expect(data.limits.maxPayout).toBe("1000000");
    expect(data.limits.autoCashoutMin).toBe("1.01000000");
    expect(data.limits.autoCashoutMax).toBe("1000.00000000");
    expect(data.fairness.algorithm).toMatch(/HMAC-SHA256/);
    // The disclosure is pre-play information. Publishing a seed, outcome or
    // balance here would leak the commitment before betting closes.
    expect(data.serverSeed).toBeUndefined();
    expect(data.crashPoint).toBeUndefined();
    expect(data.balance).toBeUndefined();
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

  it("GET /v1/games/crash/current returns the live round when one exists", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/current" });
    expect(res.statusCode).toBe(200);
    const state = res.json().data.state;
    expect(state.status).toBe("running");
    // The outcome stays secret until round.crashed. It is still in the Redis
    // hash for settlement -- it must simply never cross this public boundary.
    expect(state.crashPoint).toBeUndefined();
    expect(state.serverSeedHash).toBe(serverSeedHash(repo.serverSeeds[0]!.seed));
    await app.close();
  });

  it("GET /v1/games/crash/current reveals the crash point only after the crash", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    await redis.hset(ROUND_CURRENT_KEY, { status: "crashed", crashPoint: "3.5" });
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/current" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.state).toMatchObject({ status: "crashed", crashPoint: "3.5" });
    await app.close();
  });

  it("GET /v1/games/crash/rounds returns recent rounds newest-first", async () => {
    const { app } = await buildApp();
    await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "1",
      serverSeedId: (await repo.createServerSeed(seed)).id,
      seedHash: serverSeedHash(seed),
      clientSeed: seed.slice(0, 8),
      nonce: "1",
      crashPoint: "1.5",
    });
    await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber: "2",
      serverSeedId: (await repo.createServerSeed(seed)).id,
      seedHash: serverSeedHash(seed),
      clientSeed: seed.slice(0, 8),
      nonce: "2",
      crashPoint: "2.0",
    });
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/rounds?limit=10" });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as Array<{ roundNumber: number; crashPoint: string | null }>;
    expect(items.length).toBe(2);
    expect(items[0]!.roundNumber).toBe(2);
    expect(items[1]!.roundNumber).toBe(1);
    // both rows are still WAITING, so neither outcome may be published here
    expect(items.every((i) => i.crashPoint === null)).toBe(true);
    await app.close();
  });

  it("never exposes the internal reconciliation claim in the public rounds list", async () => {
    const { app } = await buildApp();
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = randomUUID();
    await repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: seed.slice(0, 8),
      nonce: "1",
      crashPoint: "2.25",
    });
    await repo.setRoundStatus(roundId, "settling", {
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
    });
    const res = await app.inject({ method: "GET", url: "/v1/games/crash/rounds?limit=10" });
    expect(res.statusCode).toBe(200);
    const item = res.json().data.items[0] as { status: string; crashPoint: string | null };
    expect(item.status).toBe("crashed");
    expect(item.crashPoint).toBe("2.25");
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
    // /fairness/seeds has already created the row at this point, so a second
    // change must overwrite it rather than being swallowed by an upsert that
    // leaves client_seed untouched (the production regression).
    const changed = await app.inject({
      method: "POST",
      url: "/v1/games/fairness/client-seed",
      headers: auth,
      payload: { clientSeed: "mynewseed99" },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data.clientSeed).toBe("mynewseed99");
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
    const res = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate", headers: svc });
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
    const res = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate", headers: svc });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BET_WINDOW_CLOSED");
    await app.close();
  });

  it("POST fairness/rotate requires a service token, not a player header", async () => {
    const { app } = await buildApp();
    const active = await repo.createServerSeed(seed);
    const asPlayer = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate", headers: auth });
    expect(asPlayer.statusCode).toBe(401);
    expect(asPlayer.json().error.code).toBe("UNAUTHORIZED");
    const anonymous = await app.inject({ method: "POST", url: "/v1/games/fairness/rotate" });
    expect(anonymous.statusCode).toBe(401);
    const badToken = await app.inject({
      method: "POST",
      url: "/v1/games/fairness/rotate",
      headers: { "x-service-token": "wrong" },
    });
    expect(badToken.statusCode).toBe(401);
    // no seed was revealed by any rejected attempt
    expect((await repo.getServerSeed(active.id))?.revealed).toBe(false);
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

  it("GET /internal/snapshot/:userId restores a player's view without leaking the live outcome", async () => {
    const { app } = await buildApp();
    await seedRunningRound(redis, repo);
    const seed = repo.serverSeeds[0]!;
    const roundId = "10101010-0000-4000-8000-000000000001";
    const round = await repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "roundsalt",
      nonce: "1",
      crashPoint: "2.5",
    });
    await repo.setRoundStatus(roundId, "running");
    const mine = await repo.insertBet({
      id: randomUUID(),
      userId: USER_ID,
      roundId,
      gameId: 1,
      amount: "10",
      autoCashout: null,
      clientSeed: "mine",
      nonce: "1",
      idempotencyKey: "snapshot-mine",
    });
    await repo.insertBet({
      id: randomUUID(),
      userId: "00000000-0000-4000-8000-000000000009",
      roundId,
      gameId: 1,
      amount: "20",
      autoCashout: null,
      clientSeed: "theirs",
      nonce: "2",
      idempotencyKey: "snapshot-theirs",
    });

    const anonymous = await app.inject({ method: "GET", url: `/internal/snapshot/${USER_ID}` });
    expect(anonymous.statusCode).toBe(401);
    const asPlayer = await app.inject({ method: "GET", url: `/internal/snapshot/${USER_ID}`, headers: auth });
    expect(asPlayer.statusCode).toBe(401);

    const res = await app.inject({ method: "GET", url: `/internal/snapshot/${USER_ID}`, headers: svc });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.roundId).toBe(roundId);
    expect(data.status).toBe("running");
    expect(data.serverSeedHash).toBe(seed.seedHash);
    // The Redis hash holds the outcome for settlement; this read model must not.
    expect(data.crashPoint).toBeUndefined();
    expect(data.myBets).toHaveLength(1);
    expect(data.myBets[0]).toMatchObject({
      betId: mine.id,
      roundId,
      status: "placed",
      clientSeed: "mine",
      nonce: 1,
      autoCashout: null,
    });
    expect(data.recentHistory[0]).toMatchObject({ roundId, status: "running", serverSeedHash: seed.seedHash });
    expect(data.recentHistory[0].crashPoint).toBeUndefined();
    expect(data.limits).toMatchObject({
      minBet: "1",
      maxBet: "1000000",
      maxPayout: "1000000",
      autoCashoutMin: "1.01000000",
      autoCashoutMax: "1000.00000000",
    });
    // Game supplies the read model; Realtime adds balance from Wallet. The raw
    // deciding seed is never part of a reconnect snapshot.
    expect(data.balance).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain(seed.seed);
    expect(round.seedHash).toBe(seed.seedHash);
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

  it("keeps a manual bet's second-panel marker through validation and persistence", async () => {
    wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const { app } = await buildApp(wallet);
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "20202020-0000-4000-8000-000000000001";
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
        idempotencyKey: "bet-panel-abc-1",
        panel: "s",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(repo.bets[0]!.panel).toBe("s");
    expect(published.some((e) => e.type === "bet.placed" && e.payload.panel === "s")).toBe(true);

    const malformed = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: {
        userId: USER_ID,
        roundId,
        amount: "10",
        idempotencyKey: "bet-panel-abc-2",
        panel: "third",
      },
    });
    expect(malformed.statusCode).toBe(400);
    expect(repo.bets).toHaveLength(1);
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

    // an auto-cashout whose payout would breach max_payout is refused just
    // like a manual cashout at that multiplier would be
    const overCap = await app.inject({
      method: "POST",
      url: "/internal/bets/place",
      headers: svc,
      payload: { userId: USER_ID, roundId, amount: "10", autoCashout: "200000", idempotencyKey: "bet-overcap-1" },
    });
    expect(overCap.statusCode).toBe(422);
    expect(overCap.json().error.code).toBe("BET_LIMIT");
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

  it("refuses to cash out a stale bet against the current round", async () => {
    const { app } = await buildApp(wallet);
    const seedRow = await repo.createServerSeed(randomUUID().replace(/-/g, ""));
    const currentRoundId = randomUUID();
    await redis.hset(ROUND_CURRENT_KEY, {
      roundId: currentRoundId,
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: seedRow.seedHash,
      startsAt: "",
      startedAt: new Date().toISOString(),
      crashPoint: "10000",
      multiplier: "1",
    });
    const betId = randomUUID();
    await repo.insertBet({
      id: betId,
      userId: USER_ID,
      roundId: "10101010-0000-4000-8000-000000000099",
      gameId: 1,
      amount: "100",
      autoCashout: null,
      clientSeed: "stale",
      nonce: "1",
      idempotencyKey: "stale-bet",
    });

    const cashout = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(cashout.statusCode).toBe(422);
    expect(cashout.json().error.code).toBe("BET_WINDOW_CLOSED");
    expect((await repo.getBet(betId))!.status).toBe("placed");
    expect(published.some((e) => e.type === "bet.settled")).toBe(false);
    await app.close();
  });

  it("keeps a failed settlement fan-out in the durable outbox and replays it", async () => {
    /**
     * The DB claim and the wallet credit have already happened when the live
     * fan-out throws. The player must still get a successful answer, but the
     * bet.settled event must survive somewhere an operator can replay it.
     */
    const { app, engine } = await buildApp(new FakeWalletClient({ [USER_ID]: "100" }));
    const serverSeed = await repo.createServerSeed(seed);
    const roundId = "50505050-0000-4000-8000-000000000001";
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
      payload: { userId: USER_ID, roundId, amount: "10", idempotencyKey: "bet-outbox-1" },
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
    const fanOut = vi.spyOn(engine, "cashOutBet").mockRejectedValueOnce(new Error("fan-out down"));
    const settledBefore = published.filter((e) => e.type === "bet.settled").length;

    const cashout = await app.inject({
      method: "POST",
      url: `/internal/bets/${betId}/cashout`,
      headers: svc,
      payload: { userId: USER_ID },
    });
    expect(cashout.statusCode).toBe(200);
    expect(fanOut).toHaveBeenCalledOnce();
    expect((await repo.getBet(betId))?.status).toBe("cashed_out");

    const pending = await redis.lrange("outbox:settlements", 0, -1);
    expect(pending).toHaveLength(1);
    const item = JSON.parse(pending[0]!) as Record<string, unknown>;
    expect(item).toMatchObject({
      betId,
      userId: USER_ID,
      roundId,
      amount: "10",
      payout: "10",
      multiplier: "1",
      status: "cashed_out",
      game: "crash",
    });
    expect(typeof item.timestamp).toBe("string");
    // the immediate retry used the existing event bus
    expect(published.filter((e) => e.type === "bet.settled").length).toBe(settledBefore + 1);

    const denied = await app.inject({ method: "POST", url: "/internal/outbox/replay" });
    expect(denied.statusCode).toBe(401);
    const replay = await app.inject({ method: "POST", url: "/internal/outbox/replay", headers: svc });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data).toMatchObject({ replayed: 1, failed: 0, pending: 0 });
    expect(await redis.lrange("outbox:settlements", 0, -1)).toHaveLength(0);
    expect(published.filter((e) => e.type === "bet.settled").length).toBe(settledBefore + 2);
    fanOut.mockRestore();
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
    // A refund is not a 25x win: the neutral multiplier is what History and
    // feeds must record for a cancelled bet.
    const settled = published.find((e) => e.type === "bet.settled" && e.payload.betId === betId);
    expect(settled?.payload.multiplier).toBe("1");
    expect(settled?.payload.payout).toBe("0");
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
    await app.close();
  });
});

function OTHER(): string {
  return "99999999-0000-4000-8000-000000000099";
}