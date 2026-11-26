import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import { hmacSha256Hex } from "@gp/shared-types";

type TypeRedis = Redis;

import { buildGameService } from "../src/app.js";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import { createCrashAdapter, createRouletteEngine, createSlotEngine, GameRegistry, type GameEngine } from "../src/engines/index.js";
import { gameEnvSchema } from "../src/env.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import type { InstantPayoutRow, ServerSeedRow } from "../src/repo.js";

/**
 * The instant-game bet path, through the real routes.
 *
 * The registry and the slot engine were unit tested as an abstraction. What was
 * missing was the service: a route that resolves a bet on an instant game, debits
 * the stake, credits a win, records the bet and publishes the settlement. The
 * failure modes worth testing are all money: a replay that bets twice, a stake
 * taken with no outcome recorded, and a timed game reached through a route that
 * cannot settle it.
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

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

interface Built {
  app: Awaited<ReturnType<typeof buildGameService>>;
  wallet: FakeWalletClient;
  published: Array<{ type: string; payload: Record<string, unknown> }>;
  repo: FakeGameRepository;
  /** the active server seed the instant-game path will draw from */
  seed: ServerSeedRow;
}

async function build(
  withRegistry = true,
  walletOverride?: FakeWalletClient,
  registryOverride?: GameRegistry,
): Promise<Built> {
  const repo = new FakeGameRepository();
  const redis = makeRedis();
  await redis.flushall();
  const wallet = walletOverride ?? new FakeWalletClient({ [USER]: "100000.00000000" });
  const published: Built["published"] = [];
  // an instant game derives its outcome from the active server seed, so one has
  // to exist -- there is no round whose creation would have made one
  const seed = await repo.createServerSeed("ab".repeat(32));
  // instant bets are recorded against the latest round *of that same game*
  // (NOT NULL round_id), so the slot game needs a round of its own.
  await repo.createRound({
    id: randomUUID(),
    gameId: 2,
    roundNumber: "1",
    serverSeedId: seed.id,
    seedHash: seed.seedHash,
    clientSeed: "slot-harness",
    nonce: "1",
    crashPoint: "1",
  });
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
    ...(withRegistry
      ? {
          registry:
            registryOverride ??
            new GameRegistry().register(createCrashAdapter()).register(createRouletteEngine()).register(createSlotEngine()),
        }
      : {}),
  });
  return { app, wallet, published, repo, seed };
}

const asUser = () => ({ "x-user-id": USER }) as Record<string, string>;

describe("instant games through the service", () => {
  it("lists registered games and their mode, so a client can hide the cash-out control", async () => {
    const { app } = await build();
    const res = await app.inject({ method: "GET", url: "/v1/games/instant" });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.items.map((i: { code: string }) => i.code).sort()).toEqual(["crash", "roulette", "slot"]);
    const slot = data.items.find((i: { code: string }) => i.code === "slot");
    expect(slot.mode).toBe("instant");
    expect(slot.supportsAutoCashout).toBe(false);
    const roulette = data.items.find((i: { code: string }) => i.code === "roulette");
    expect(roulette.mode).toBe("instant");
    expect(roulette.supportsAutoCashout).toBe(false);
    expect(data.timed).toContain("crash");
    expect(data.instant).toContain("slot");
    expect(data.instant).toContain("roulette");
  });

  it("resolves a bet, takes the stake, and records a settled outcome", async () => {
    const { app, wallet, published } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    // the stake is taken exactly once, whatever the outcome
    const debits = wallet.ledger.filter((e) => e.type === "bet");
    expect(debits).toHaveLength(1);
    // toMoney renders the shortest exact form; the padding that reaches a
    // NUMERIC(20,8) column is applied at the boundary, not in every string
    expect(Number(debits[0]?.amount)).toBe(10);
    // and the bet comes back settled, never "placed"
    expect(["cashed_out", "lost"]).toContain(data.bet.status);
    expect(data.outcome.status).toBe(data.bet.status === "cashed_out" ? "won" : "lost");
    // one settlement event, which is what rewards and tournaments advance from
    const settled = published.filter((p) => p.type === "bet.settled");
    expect(settled).toHaveLength(1);
    expect(settled[0]?.payload.game).toBe("slot");
    // history drops settlements without roundId, so the spin must reach the ledger
    expect(typeof settled[0]?.payload.roundId).toBe("string");
    expect((settled[0]?.payload.roundId as string).length).toBeGreaterThan(0);
  });

  it("credits a win for exactly the engine's payout", async () => {
    // run enough spins to be certain to hit a winner, so the assertion is about
    // the wiring rather than about luck
    const { app, wallet } = await build();
    let sawWin = false;
    for (let i = 0; i < 40 && !sawWin; i++) {
      const before = wallet.ledger.length;
      const res = await app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
      });
      const data = res.json().data;
      if (data.bet.status === "cashed_out") {
        sawWin = true;
        const added = wallet.ledger.slice(before);
        const payouts = added.filter((e) => e.type === "payout");
        expect(payouts).toHaveLength(1);
        expect(Number(payouts[0]?.amount)).toBe(Number(data.bet.payout));
        expect(payouts[0]?.idempotencyKey).toContain("instant-payout");
      }
    }
    expect(sawWin, "expected at least one winning spin in 40 tries").toBe(true);
  });

  it("still pays the win when the wallet is briefly unavailable", async () => {
    /**
     * The instant games decide their outcome in the request that places the bet, so there
     * is nothing for a client to retry: one failed credit and the win is recorded with no
     * money behind it. The leaderboard sums recorded `cashed_out` payouts, which makes
     * that a ranked-but-unpaid win rather than merely a stuck escrow.
     *
     * So the payout is retried, safely, because the idempotency key is stable across
     * attempts. Here the wallet fails its first credit and recovers, which is the shape
     * of a wallet briefly unavailable under load.
     */
    // fail exactly one credit, then behave
    const flaky = new FakeWalletClient({ [USER]: "100000.00000000" }, { failCreditTimes: 1 });
    const { app, wallet } = await build(true, flaky);

    let sawWin = false;
    for (let i = 0; i < 40 && !sawWin; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
      });
      const data = res.json().data;
      if (data.bet.status !== "cashed_out") continue;
      sawWin = true;
      // the retry rode out the outage: the payout is in the ledger...
      const payouts = wallet.ledger.filter((e) => e.type === "payout");
      expect(payouts.length).toBeGreaterThanOrEqual(1);
      // ...it matches the recorded outcome, so the record and the money agree...
      expect(Number(payouts[0]?.amount)).toBe(Number(data.bet.payout));
      // ...and it was paid once, because every attempt shared one idempotency key
      const keys = new Set(payouts.map((e) => e.idempotencyKey));
      expect(keys.size).toBe(1);
    }
    expect(sawWin, "expected at least one winning spin in 40 tries").toBe(true);
    expect(wallet.creditAttempts ?? 0).toBeGreaterThan(1);
    await app.close();
  });

  it("queues the decided payout before crediting and closes the outbox on success", async () => {
    const wallet = new FakeWalletClient({ [USER]: "100000.00000000" });
    const built = await build(true, wallet);
    const outboxAtCredit: InstantPayoutRow[][] = [];
    wallet.onCredit = async (input) => {
      if (input.type === "payout") outboxAtCredit.push(await built.repo.listInstantPayouts(200));
    };

    let sawWin = false;
    for (let i = 0; i < 40 && !sawWin; i++) {
      const res = await built.app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
      });
      const data = res.json().data;
      if (data.bet.status !== "cashed_out") continue;
      sawWin = true;
      // The durable intent existed at the moment the wallet was asked to pay,
      // so a crash mid-credit can always be recovered from the outbox.
      expect(outboxAtCredit.some((rows) => rows.some((row) => row.betId === data.bet.id))).toBe(true);
      // ...and a completed payment is closed out, leaving no debt to drain.
      expect(await built.repo.listInstantPayouts(200)).toHaveLength(0);
      expect(built.published.filter((p) => p.type === "bet.settled" && p.payload.betId === data.bet.id)).toHaveLength(1);
    }
    expect(sawWin, "expected at least one winning spin in 40 tries").toBe(true);
    await built.app.close();
  });

  it("keeps an unpaid win in the outbox until a replay pays it exactly once", async () => {
    const wallet = new FakeWalletClient({ [USER]: "100000.00000000" }, { failCredit: true });
    const built = await build(true, wallet);
    let unpaid: { key: string; betId: string } | null = null;
    for (let i = 0; i < 40 && !unpaid; i++) {
      const key = randomUUID();
      const res = await built.app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: key },
      });
      const data = res.json().data;
      if (data.bet.status === "placed" && data.outcome.status === "won") {
        unpaid = { key, betId: data.bet.id };
      }
    }
    expect(unpaid, "expected at least one unpaid winning spin in 40 tries").not.toBeNull();

    const queued = await built.repo.listInstantPayouts(200);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.betId).toBe(unpaid!.betId);
    expect(queued[0]!.idempotencyKey).toBe(`instant-payout:${unpaid!.betId}`);
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(0);
    expect(built.published.some((p) => p.type === "bet.settled" && p.payload.betId === unpaid!.betId)).toBe(false);

    wallet.opts.failCredit = false;
    const replay = await built.app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: unpaid!.key },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.payoutDelivered).toBe(true);
    expect(await built.repo.listInstantPayouts(200)).toHaveLength(0);
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
    expect(built.published.filter((p) => p.type === "bet.settled" && p.payload.betId === unpaid!.betId)).toHaveLength(1);
    await built.app.close();
  });

  it("pays nothing on a loss", async () => {
    const { app, wallet } = await build();
    for (let i = 0; i < 40; i++) {
      const before = wallet.ledger.length;
      const res = await app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
      });
      if (res.json().data.bet.status === "lost") {
        expect(wallet.ledger.slice(before).filter((e) => e.type === "payout")).toHaveLength(0);
        expect(res.json().data.bet.payout).toBe("0.00000000");
        return;
      }
    }
    throw new Error("expected at least one losing spin in 40 tries");
  });

  it("replays a repeated idempotency key instead of betting again", async () => {
    const { app, wallet } = await build();
    const key = randomUUID();
    const body = { userId: USER, amount: "10.00000000", idempotencyKey: key };
    const first = await app.inject({ method: "POST", url: "/v1/games/instant/slot/bets", headers: asUser(), payload: body });
    const second = await app.inject({ method: "POST", url: "/v1/games/instant/slot/bets", headers: asUser(), payload: body });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.replay).toBe(true);
    // the replay must not have taken a second stake
    expect(wallet.ledger.filter((e) => e.type === "bet")).toHaveLength(1);
    expect(second.json().data.bet.id).toBe(first.json().data.bet.id);
  });

  it("uses the Idempotency-Key header for replay protection", async () => {
    const { app, wallet } = await build();
    const key = randomUUID();
    const headers = { ...asUser(), "idempotency-key": key };
    // Header only: the body field is legacy and is deliberately absent here.
    const payload = { userId: USER, amount: "10.00000000" };
    const first = await app.inject({ method: "POST", url: "/v1/games/instant/slot/bets", headers, payload });
    const second = await app.inject({ method: "POST", url: "/v1/games/instant/slot/bets", headers, payload });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.replay).toBe(true);
    expect(second.json().data.bet.id).toBe(first.json().data.bet.id);
    expect(wallet.ledger.filter((e) => e.type === "bet")).toHaveLength(1);

    // A malformed header is refused before any wallet movement, rather than
    // silently falling back to the legacy body field.
    const bad = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: { ...asUser(), "idempotency-key": "not-a-uuid" },
      payload,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
    expect(wallet.ledger.filter((e) => e.type === "bet")).toHaveLength(1);
  });

  it("refuses a timed game on the instant route", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/crash/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    // crash needs a round to attach the bet to, and this route has none, so it
    // is refused rather than half-handled
    expect(res.statusCode).toBe(422);
  });

  it("404s an unknown game", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/blackjack/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(404);
  });

  it("503s rather than crashing when no registry is configured", async () => {
    const { app } = await build(false);
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    // the crash-only surface still boots, but the route says so plainly
    expect(res.statusCode).toBe(503);
  });

  it("enforces the min and max bet on an instant game", async () => {
    const { app } = await build();
    for (const amount of ["0.50000000", "99999999.00000000"]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount, idempotencyKey: randomUUID() },
      });
      expect(res.statusCode, amount).toBe(422);
      expect(res.json().error.code).toBe("BET_LIMIT");
    }
  });

  it("requires userId, amount and an idempotency key", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(400);
  });

  it("does not resolve a spin the player cannot afford", async () => {
    // a different player, with no balance at all
    const broke = "00000000-0000-4000-8000-00000000feed";
    const { app, wallet, published } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: { "x-user-id": broke },
      payload: { userId: broke, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INSUFFICIENT_FUNDS");
    // no stake taken, no bet recorded, and crucially no settlement published:
    // an unresolved spin must not reach rewards or tournament standings
    expect(wallet.ledger).toHaveLength(0);
    expect(published.filter((p) => p.type === "bet.settled")).toHaveLength(0);
  });

  it("settles a roulette casino bet and pays the win", async () => {
    const { app, wallet, published, repo, seed } = await build();
    // roulette needs a round of its own to record the bet against (NOT NULL round_id)
    repo.games.push({ id: 3, code: "roulette", name: "Roulette", enabled: true });
    // The bet path draws with the *next* user-seed nonce, so the row starts at 0
    // and the engine will use nonce 1. Setting it to 1 here would make the engine
    // draw nonce 2 while the bet recorded nonce 1.
    repo.userSeeds.push({ id: randomUUID(), userId: USER, serverSeedId: seed.id, clientSeed: "roulette-harness", nonce: "0", active: true, createdAt: new Date().toISOString() });
    await repo.createRound({
      id: randomUUID(),
      gameId: 3,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "roulette-harness",
      nonce: "1",
      crashPoint: "1",
    });

    const digest = hmacSha256Hex(seed.seed, "roulette-harness:1");
    const drawn = parseInt(digest.slice(0, 8), 16) % 37;
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/roulette/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID(), bet: { kind: "straight", number: drawn } },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.bet.status).toBe("cashed_out");
    expect(data.outcome.status).toBe("won");
    // stake taken once, payout credited once, settlement published once
    expect(wallet.ledger.filter((e) => e.type === "bet")).toHaveLength(1);
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
    expect(Number(wallet.ledger.filter((e) => e.type === "payout")[0]?.amount)).toBe(Number(data.bet.payout));
    expect(published.filter((p) => p.type === "bet.settled")).toHaveLength(1);
    expect(published[0]?.payload.game).toBe("roulette");
  });

  it("settles a losing roulette bet without crediting a payout", async () => {
    const { app, wallet, published, repo, seed } = await build();
    repo.games.push({ id: 3, code: "roulette", name: "Roulette", enabled: true });
    repo.userSeeds.push({ id: randomUUID(), userId: USER, serverSeedId: seed.id, clientSeed: "roulette-harness", nonce: "0", active: true, createdAt: new Date().toISOString() });
    await repo.createRound({
      id: randomUUID(),
      gameId: 3,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "roulette-harness",
      nonce: "1",
      crashPoint: "1",
    });
    const digest = hmacSha256Hex(seed.seed, "roulette-harness:1");
    const drawn = parseInt(digest.slice(0, 8), 16) % 37;
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/roulette/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID(), bet: { kind: "straight", number: (drawn + 1) % 37 } },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.bet.status).toBe("lost");
    expect(data.outcome.status).toBe("lost");
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(0);
    expect(data.bet.payout).toBe("0.00000000");
    expect(published.filter((p) => p.type === "bet.settled")).toHaveLength(1);
    expect(published[0]?.payload.game).toBe("roulette");
  });

  it("rejects an invalid roulette wager with a 400 before taking the stake", async () => {
    const { app, wallet, published, repo, seed } = await build();
    repo.games.push({ id: 3, code: "roulette", name: "Roulette", enabled: true });
    repo.userSeeds.push({ id: randomUUID(), userId: USER, serverSeedId: seed.id, clientSeed: "roulette-harness", nonce: "0", active: true, createdAt: new Date().toISOString() });
    await repo.createRound({
      id: randomUUID(),
      gameId: 3,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "roulette-harness",
      nonce: "1",
      crashPoint: "1",
    });

    // a wager the engine cannot name used to be settled as a loss -- the stake
    // was taken for a bet the player never made
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/roulette/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID(), bet: { kind: "rad" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.message).toMatch(/kind must be one of/);
    expect(wallet.ledger).toHaveLength(0);
    expect(published.filter((p) => p.type === "bet.settled")).toHaveLength(0);
    expect(repo.bets).toHaveLength(0);
  });

  it("requires a wager for roulette", async () => {
    const { app, wallet, repo, seed } = await build();
    repo.games.push({ id: 3, code: "roulette", name: "Roulette", enabled: true });
    repo.userSeeds.push({ id: randomUUID(), userId: USER, serverSeedId: seed.id, clientSeed: "roulette-harness", nonce: "0", active: true, createdAt: new Date().toISOString() });
    await repo.createRound({
      id: randomUUID(),
      gameId: 3,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "roulette-harness",
      nonce: "1",
      crashPoint: "1",
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/roulette/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/bet object is required/);
    expect(wallet.ledger).toHaveLength(0);
  });

  it("rejects a bet body that fails the shared money grammar before taking the stake", async () => {
    const { app, wallet } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "-5", idempotencyKey: randomUUID(), bet: { kind: "slot" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(wallet.ledger).toHaveLength(0);
  });

  it("refuses to spend another player's balance", async () => {
    const { app, wallet, published } = await build();
    const victim = "00000000-0000-4000-8000-00000000beef";
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(), // authenticated as USER
      payload: { userId: victim, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    expect(wallet.ledger).toHaveLength(0);
    expect(published.filter((p) => p.type === "bet.settled")).toHaveLength(0);
  });

  it("refuses an instant bet with no authenticated caller", async () => {
    const { app, wallet } = await build();
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(401);
    expect(wallet.ledger).toHaveLength(0);
  });

  it("never takes the stake when outcome resolution fails", async () => {
    const slot = createSlotEngine();
    const broken: GameEngine = {
      code: slot.code,
      displayName: slot.displayName,
      mode: slot.mode,
      supportsAutoCashout: slot.supportsAutoCashout,
      isWinningAt: (cp, m) => slot.isWinningAt(cp, m),
      cashoutPayout: (s, m) => slot.cashoutPayout(s, m),
      roundOutcome: (r) => slot.roundOutcome(r),
      resolveBet: () => {
        throw new Error("reels unavailable");
      },
    };
    const registry = new GameRegistry().register(createCrashAdapter()).register(createRouletteEngine()).register(broken);
    const { app, wallet, repo } = await build(true, undefined, registry);
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(500);
    expect(wallet.ledger).toHaveLength(0);
    expect(repo.bets).toHaveLength(0);
  });

  it("returns the stake when the bet row cannot be inserted", async () => {
    const wallet = new FakeWalletClient({ [USER]: "100" });
    const { app, repo } = await build(true, wallet);
    repo.failInserts = true;
    const res = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(repo.bets).toHaveLength(0);
    expect(wallet.balances.get(USER)).toBe("100");
    expect(wallet.ledger.filter((e) => e.type === "bet_refund")).toHaveLength(1);
  });

  /** Place spins until one wins, so the payout path is exercised deterministically. */
  interface WinData {
    bet: { id: string; status: string };
    outcome: { status: string; payout: string };
  }

  async function firstWin(app: Built["app"]): Promise<{ betId: string; key: string; data: WinData }> {
    for (let i = 0; i < 60; i++) {
      const key = randomUUID();
      const res = await app.inject({
        method: "POST",
        url: "/v1/games/instant/slot/bets",
        headers: asUser(),
        payload: { userId: USER, amount: "10.00000000", idempotencyKey: key },
      });
      const data = res.json().data as WinData;
      if (data?.outcome?.status === "won") return { betId: data.bet.id, key, data };
    }
    throw new Error("no winning spin in 60 tries");
  }

  it("queues an unpaid win durably and repairs it when the key is replayed", async () => {
    // three failures consume the whole creditWithRetry window; the next credit
    // (the replay) succeeds, which is exactly the recovery being tested.
    const wallet = new FakeWalletClient({ [USER]: "100000.00000000" }, { failCreditTimes: 3 });
    const { app, repo, published } = await build(true, wallet);
    const { betId, key, data } = await firstWin(app);

    expect(data.bet.status).toBe("placed");
    expect((await repo.getBet(betId))!.status).toBe("placed");
    expect(repo.instantPayouts).toMatchObject([
      { betId, userId: USER, idempotencyKey: `instant-payout:${betId}` },
    ]);
    const owed = repo.instantPayouts[0]!.amount;
    expect(Number(owed)).toBeGreaterThan(0);
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(0);
    // no settlement event yet: History keys on betId, so a `placed` placeholder
    // would permanently hide the real win once the payout lands
    expect(published.filter((e) => e.type === "bet.settled" && e.payload.betId === betId)).toHaveLength(0);

    const replay = await app.inject({
      method: "POST",
      url: "/v1/games/instant/slot/bets",
      headers: asUser(),
      payload: { userId: USER, amount: "10.00000000", idempotencyKey: key },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data).toMatchObject({ replay: true, payoutDelivered: true });
    expect((await repo.getBet(betId))!.status).toBe("cashed_out");
    expect(repo.instantPayouts).toHaveLength(0);
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
    expect(published.filter((e) => e.type === "bet.settled" && e.payload.betId === betId)).toMatchObject([
      { payload: { status: "cashed_out", payout: owed } },
    ]);
  });

  it("drains pending instant payouts from the internal outbox", async () => {
    const wallet = new FakeWalletClient({ [USER]: "100000.00000000" }, { failCreditTimes: 3 });
    const { app, repo } = await build(true, wallet);
    const { betId } = await firstWin(app);
    expect(repo.instantPayouts).toHaveLength(1);

    const denied = await app.inject({ method: "POST", url: "/internal/payouts/replay" });
    expect(denied.statusCode).toBe(401);
    const drained = await app.inject({
      method: "POST",
      url: "/internal/payouts/replay",
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(drained.statusCode).toBe(200);
    expect(drained.json().data).toMatchObject({ replayed: 1, failed: 0, pending: 0 });
    expect((await repo.getBet(betId))!.status).toBe("cashed_out");
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
  });
});
