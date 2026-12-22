import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { CrashRoundEngine, type RoundEngineConfig, ROUND_BETS_KEY, ROUND_EXPOSURE_KEY, ROUND_CURRENT_KEY, LEADER_LOCK_KEY } from "../src/engine.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import { computeCrashPoint, crashToMoney, multiplierAtElapsedMs, serverSeedHash } from "@gp/shared-types";

const config: RoundEngineConfig = {
  gameCode: "crash",
  bettingWindowMs: 5000,
  tickIntervalMs: 100,
  houseEdge: 0.01,
  minBet: "1",
  maxBet: "1000000",
  maxPayout: "1000000",
  gapMs: 1,
};

const USER_ID = "00000000-0000-4000-8000-000000000002";

interface TestBet {
  userId: string;
  amount: string;
  autoCashout: string | null;
}

interface RunOpts {
  wallet?: FakeWalletClient;
  bets: TestBet[];
  seed?: { seed: string };
  config?: Partial<RoundEngineConfig>;
  /** Simulate a manual cash-out whose Redis fan-out failed after the DB claim. */
  settleInDb?: boolean;
  /** Model a restart: the durable row exists but the live hash was lost. */
  skipLiveHash?: boolean;
  /** Fail one publish to observe the round before settlement finished. */
  failPublish?: (type: string, payload: Record<string, unknown>) => Error | null;
}

class Harness {
  repo = new FakeGameRepository();
  redis = new RedisMock() as unknown as TypeRedis;
  wallet = new FakeWalletClient();
  published: Array<{ type: string; payload: Record<string, unknown> }> = [];
  logs: string[] = [];
  engine: CrashRoundEngine | null = null;

  async reset() {
    this.repo = new FakeGameRepository();
    this.redis = new RedisMock() as unknown as TypeRedis;
    await this.redis.flushall();
    this.wallet = new FakeWalletClient();
    this.published = [];
    this.logs = [];
    this.engine = null;
  }

  makeEngine(opts: RunOpts): CrashRoundEngine {
    let t = 0;
    const base = Date.now();
    const engine = new CrashRoundEngine({
      repo: this.repo,
      redis: this.redis,
      config: { ...config, ...opts.config },
      wallet: opts.wallet ?? this.wallet,
      publish: async (type, payload) => {
        const failure = opts.failPublish?.(type, payload);
        if (failure) throw failure;
        this.published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
      now: () => base + t,
      log: (msg) => { this.logs.push(msg); },
      sleep: async (ms) => {
        if (ms === config.bettingWindowMs && opts.bets.length > 0) {
          const roundId = engine.currentRound?.roundId;
          if (roundId && engine.currentRound?.crashPoint) {
            let exposure = "0";
            for (const b of opts.bets) {
              const betId = randomUUID();
              await this.repo.insertBet({
                id: betId,
                userId: b.userId,
                roundId,
                gameId: 1,
                amount: b.amount,
                autoCashout: b.autoCashout,
                clientSeed: "chg" + betId.slice(0, 6),
                nonce: "1",
                idempotencyKey: `bet-${betId}`,
              });
              if (!opts.skipLiveHash) {
                await this.redis.hset(ROUND_BETS_KEY(roundId), betId, JSON.stringify({ betId, userId: b.userId, amount: b.amount, autoCashout: b.autoCashout, status: "placed" }));
              }
              if (opts.settleInDb) await this.repo.claimBetCashout(betId, "2", "20");
              exposure = String(Number(exposure) + Number(b.amount));
            }
            await this.redis.incrbyfloat(ROUND_EXPOSURE_KEY(roundId), exposure);
          }
        }
        await new Promise((r) => setTimeout(r, 0));
        t += ms;
      },
    });
    this.engine = engine;
    return engine;
  }

  /**
   * Run one round; bets are injected during the WAITING sleep into the LIVE round
   * (the same hook the HTTP bet route uses).
   */
  async runOnce(opts: RunOpts): Promise<{ crashPoint: string; seedId: string }> {
    if (opts.seed) await this.repo.createServerSeed(opts.seed.seed);
    const engine = this.makeEngine(opts);
    const round = await engine.runOneRound();
    return { crashPoint: round.crashPoint, seedId: String(round.serverSeedHash) };
  }
}

describe("crash engine round lifecycle", () => {
  let h: Harness;

  beforeEach(async () => {
    h = new Harness();
    await h.reset();
  });

  it("runs WAITING->RUNNING->CRASHED->SETTLED and the crash point matches the committed seed pair", async () => {
    // Crash point depends on a random per-round client seed; a crash of exactly
    // 1.00 crashes instantly without a tick, so re-run until a live round exists.
    let ran = false;
    for (let i = 0; i < 60 && !ran; i += 1) {
      await h.reset();
      const seed = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
      await h.runOnce({ bets: [], seed: { seed } });
      const types = h.published.map((e) => e.type);
      if (types.includes("round.tick")) {
        ran = true;
        expect(types).toContain("round.waiting");
        expect(types).toContain("round.started");
        expect(types).toContain("round.crashed");
        expect(h.published.filter((e) => e.type === "bet.settled").length).toBe(0);
        const waiting = h.published.find((e) => e.type === "round.waiting")!;
        expect(waiting.payload).not.toHaveProperty("serverSeed");
        expect(waiting.payload).not.toHaveProperty("crashPoint");

        const rounds = h.repo.rounds;
        expect(rounds.length).toBe(1);
        const round = rounds[0]!;
        const serverSeed = (await h.repo.getServerSeed(round.serverSeedId))!;
        const expected = crashToMoney(computeCrashPoint(serverSeed.seed, round.clientSeed, Number(round.nonce), config.houseEdge));
        expect(round.crashPoint).toBe(expected);
        expect(serverSeed.id).not.toBe(h.repo.serverSeeds[0]?.id);
        expect(round.seedHash).toBe(serverSeedHash(serverSeed.seed));
        expect(round.status).toBe("settled");

        // The crash frame carries only the outcome: the seed that decided it
        // is disclosed after settlement, never inside the event or tick frames.
        const crashed = h.published.find((e) => e.type === "round.crashed")!;
        expect(crashed.payload).toEqual({ roundId: round.id, crashPoint: expected });
        expect(crashed.payload).not.toHaveProperty("serverSeed");
        expect(crashed.payload).not.toHaveProperty("clientSeed");
        expect(crashed.payload).not.toHaveProperty("nonce");
        expect(serverSeed.revealed).toBe(true);
        const transitions = await h.repo.listRoundTransitions(round.id);
        expect(transitions.map((t) => `${t.fromStatus}->${t.toStatus}`)).toEqual([
          "waiting->running", "running->crashed", "crashed->settled",
        ]);
      }
    }
    expect(ran).toBe(true);
  });

  it("marks placed bets lost on crash and publishes one bet.settled per bet", async () => {
    await h.runOnce({ bets: [{ userId: USER_ID, amount: "50", autoCashout: null }] });

    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("lost");
    // claimBetLost mirrors NUMERIC(20,8), as the real DB returns it
    expect(bet.payout).toBe("0.00000000");
    const settled = h.published.filter((e) => e.type === "bet.settled");
    expect(settled.length).toBe(1);
    expect(settled[0]!.payload).toMatchObject({ betId: bet.id, payout: "0", status: "lost", amount: "50" });
    expect(h.repo.rounds[0]!.status).toBe("settled");
  });

  it("credits the wallet for a bet that cashes out before the crash; other placed bets go lost", async () => {
    // Crash point is random: keep running rounds until one holds long enough for
    // the 2.00 auto-cashout (P(crash >= 2) ~ 0.49, so a few rounds usually suffice).
    let hit: { bet: (typeof h.repo.bets)[number]; wallet: FakeWalletClient } | null = null;
    for (let i = 0; i < 60 && !hit; i += 1) {
      await h.reset();
      const w = new FakeWalletClient({ [USER_ID]: "1000" });
      await h.runOnce({
        wallet: w,
        bets: [
          { userId: USER_ID, amount: "100", autoCashout: "2.00" },
          { userId: "99999999-0000-4000-8000-0000000000aa", amount: "25", autoCashout: null },
        ],
      });
      const cashed = h.repo.bets.find((b) => b.status === "cashed_out");
      if (cashed && h.repo.bets.every((b) => b.status === "cashed_out" || b.status === "lost")) {
        hit = { bet: cashed, wallet: w };
      }
    }
    expect(hit).not.toBeNull();
    if (!hit) return;
    const { bet, wallet } = hit;
    expect(bet.cashoutMultiplier).toBe("2.00");
    expect(bet.payout).toBe("200");

    // Wallet math: started 1000, cashed bet of 100 at 2.00 -> +200 credit.
    expect(wallet.balances.get(USER_ID)).toBe("1200");

    const loser = h.repo.bets.find((b) => b.id !== bet.id)!;
    expect(loser.status).toBe("lost");
    expect(loser.payout).toBe("0.00000000");
    const settled = h.published.filter((e) => e.type === "bet.settled");
    expect(settled.length).toBe(2);
    const items = settled.map((e) => e.payload);
    expect(items.some((p) => p.status === "cashed_out" && p.payout === "200")).toBe(true);
    expect(items.some((p) => p.status === "lost" && p.payout === "0")).toBe(true);
  });

  it("does not record a cashout when the wallet credit is rejected without movement (bet ends lost, no ledger entry)", async () => {
    // The credit is rejected with a code that proves no wallet movement
    // happened (WALLET_CLOSED), so the claim is released: the bet can never
    // be cashed_out regardless of the random crash point; it must end lost
    // with nothing recorded in the ledger.
    await h.reset();
    await h.runOnce({
      wallet: new FakeWalletClient({ [USER_ID]: "1000" }, { failCredit: true, failCreditCode: "WALLET_CLOSED" }),
      bets: [{ userId: USER_ID, amount: "10", autoCashout: "1.20" }],
    });
    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("lost");
    expect(bet.payout).toBe("0.00000000");
    expect(h.repo.rounds[0]!.status).toBe("settled");
  });

  it("preserves the original cashout claim when the wallet credit fails ambiguously", async () => {
    // WALLET_UNAVAILABLE proves nothing about movement (the credit may have
    // landed), so the engine must keep the original claim + payout verbatim
    // for same-key recovery instead of releasing the bet to `lost`.
    let found = false;
    for (let i = 0; i < 60 && !found; i += 1) {
      await h.reset();
      const w = new FakeWalletClient({ [USER_ID]: "1000" }, { failCredit: true });
      await h.runOnce({
        wallet: w,
        bets: [{ userId: USER_ID, amount: "10", autoCashout: "1.20" }],
      });
      const bet = h.repo.bets[0]!;
      if (bet.status === "cashed_out") {
        found = true;
        expect(bet.cashoutMultiplier).toBe("1.20");
        expect(bet.payout).toBe("12");
        expect(w.balances.get(USER_ID)).toBe("1000");
      }
    }
    expect(found).toBe(true);
  });

  it("auto-cashout above the crash point can never pay out (bet lost, nothing credited)", async () => {
    let found = false;
    for (let i = 0; i < 60 && !found; i += 1) {
      await h.reset();
      const w = new FakeWalletClient({ [USER_ID]: "100" });
      await h.runOnce({ wallet: w, bets: [{ userId: USER_ID, amount: "10", autoCashout: "1000" }] });
      const bet = h.repo.bets[0]!;
      if (bet.status === "lost") {
        found = true;
        expect(bet.payout).toBe("0.00000000");
        expect(w.balances.get(USER_ID)).toBe("100");
      }
    }
    expect(found).toBe(true);
  });

  it("does not overwrite a paid win when the crash settles a stale live bet", async () => {
    // The manual route claims and pays in the DB before it updates Redis. If
    // that fan-out fails, the bet is still `placed` in the round hash; crash
    // settlement must leave the paid row alone and emit no second event.
    await h.runOnce({
      wallet: new FakeWalletClient({ [USER_ID]: "1000" }),
      settleInDb: true,
      bets: [{ userId: USER_ID, amount: "10", autoCashout: null }],
    });
    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("cashed_out");
    expect(bet.payout).toBe("20");
    expect(h.published.filter((e) => e.type === "bet.settled")).toHaveLength(0);
  });

  it("never credits an auto-cashout beyond max_payout", async () => {
    // A 10 stake with a 1000x target would pay 10000, far above a cap of 20.
    // The engine must honour at most 2x (20 / 10) even for a bet already in
    // flight when the placement check was not in force.
    let hit = false;
    for (let i = 0; i < 60 && !hit; i += 1) {
      await h.reset();
      const w = new FakeWalletClient({ [USER_ID]: "1000" });
      const { crashPoint } = await h.runOnce({
        wallet: w,
        config: { maxPayout: "20" },
        bets: [{ userId: USER_ID, amount: "10", autoCashout: "1000" }],
      });
      if (Number(crashPoint) < 2) continue; // round ended before the capped target
      hit = true;
      const bet = h.repo.bets[0]!;
      expect(bet.status).toBe("cashed_out");
      expect(bet.payout).toBe("20");
      expect(bet.cashoutMultiplier).toBe("2");
      expect(w.balances.get(USER_ID)).toBe("1020");
    }
    expect(hit).toBe(true);
  });

  it("multiplierAtElapsedMs reproduces the accepted formula at key points", () => {
    expect(multiplierAtElapsedMs(0)).toBe("1");
    expect(multiplierAtElapsedMs(100)).toBe("1");
    expect(multiplierAtElapsedMs(20000)).toBe("3.32");
    const distinct = new Set<number>();
    for (let ms = 0; ms < 60000; ms += 500) distinct.add(Number(multiplierAtElapsedMs(ms)));
    expect(distinct.size).toBeGreaterThan(20);
  });
});

describe("crash engine current-round read cache", () => {
  const h = new Harness();

  beforeEach(async () => {
    await h.reset();
  });

  function makeEngine(): CrashRoundEngine {
    return new CrashRoundEngine({
      repo: h.repo,
      redis: h.redis,
      config,
      wallet: h.wallet,
      publish: async () => ({ streamKey: "events:x", id: "1" }),
    });
  }

  it("serves the cached round inside the TTL and refreshes after it", async () => {
    const engine = makeEngine();
    await h.redis.hset(ROUND_CURRENT_KEY, {
      roundId: "11111111-0000-4000-8000-000000000001",
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: "a".repeat(64),
      crashPoint: "10000",
      multiplier: "1",
    });
    const first = await engine.readCurrentRoundCached(50);
    expect(first?.roundId).toBe("11111111-0000-4000-8000-000000000001");

    // Redis is the source of truth, but within the TTL the cache must win --
    // that is the whole point of the poll path.
    await h.redis.hset(ROUND_CURRENT_KEY, "roundId", "22222222-0000-4000-8000-000000000002");
    const cached = await engine.readCurrentRoundCached(50);
    expect(cached?.roundId).toBe("11111111-0000-4000-8000-000000000001");

    // and after the TTL the fresh value is read again
    await new Promise((resolve) => setTimeout(resolve, 60));
    const refreshed = await engine.readCurrentRoundCached(50);
    expect(refreshed?.roundId).toBe("22222222-0000-4000-8000-000000000002");
  });

  it("readCurrentRound stays uncached for the money paths", async () => {
    const engine = makeEngine();
    await h.redis.hset(ROUND_CURRENT_KEY, {
      roundId: "11111111-0000-4000-8000-000000000001",
      game: "crash",
      status: "running",
      roundNumber: "1",
      serverSeedHash: "a".repeat(64),
      crashPoint: "10000",
      multiplier: "1",
    });
    await engine.readCurrentRoundCached(50);
    await h.redis.hset(ROUND_CURRENT_KEY, "roundId", "22222222-0000-4000-8000-000000000002");
    const fresh = await engine.readCurrentRound();
    expect(fresh?.roundId).toBe("22222222-0000-4000-8000-000000000002");
  });
});

describe("crash settlement durability", () => {
  let h: Harness;

  beforeEach(async () => {
    h = new Harness();
    await h.reset();
  });

  async function seedRound(status: "waiting" | "running" | "crashed"): Promise<{ roundId: string; betId: string }> {
    const seed = await h.repo.createServerSeed("durable-seed");
    const roundId = randomUUID();
    await h.repo.createRound({
      id: roundId,
      gameId: 1,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "client",
      nonce: "1",
      crashPoint: "2.50",
    });
    // A RUNNING/CRASHED round always has a start time in Postgres. The fake
    // must set it too, or reconciliation correctly reads a missing start as
    // WAITING and refunds instead of settling the bet as a loss.
    await h.repo.forceRoundStatus(roundId, status, status === "waiting" ? {} : { startedAt: new Date().toISOString() });
    const betId = randomUUID();
    await h.repo.insertBet({
      id: betId,
      userId: USER_ID,
      roundId,
      gameId: 1,
      amount: "10",
      autoCashout: null,
      clientSeed: "client",
      nonce: "1",
      idempotencyKey: `durable-${betId}`,
    });
    return { roundId, betId };
  }

  it("settles from durable rows even when the live Redis hash was lost", async () => {
    await h.runOnce({ bets: [{ userId: USER_ID, amount: "50", autoCashout: null }], skipLiveHash: true });

    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("lost");
    expect(h.published.filter((e) => e.type === "bet.settled")).toHaveLength(1);
    expect(h.repo.rounds[0]!.status).toBe("settled");
  });

  it("records a lost settlement fan-out durably without stranding the round", async () => {
    let failed = false;
    await expect(
      h.runOnce({
        bets: [{ userId: USER_ID, amount: "50", autoCashout: null }],
        failPublish: (type) => {
          if (type === "bet.settled" && !failed) {
            failed = true;
            return new Error("event bus down");
          }
          return null;
        },
      }),
    ).resolves.toBeDefined();

    // The bet row is final and the round closes: a fan-out failure is no longer
    // an exception thrown after an irreversible claim that nobody can retry.
    expect((await h.repo.getBet(h.repo.bets[0]!.id))!.status).toBe("lost");
    expect(h.repo.rounds[0]!.status).toBe("settled");
    // The immediate retry succeeded, but the durable record stays until the
    // replay route drains it, so a second outage cannot lose the event.
    expect(h.published.filter((e) => e.type === "bet.settled")).toHaveLength(1);

    const outbox = await h.redis.lrange("outbox:settlements", 0, -1);
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0]!)).toMatchObject({
      betId: h.repo.bets[0]!.id,
      userId: USER_ID,
      status: "lost",
      payout: "0",
    });
  });

  it("reconciles an interrupted RUNNING round from Postgres with no live state", async () => {
    const { roundId, betId } = await seedRound("running");
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const engine = h.makeEngine({ bets: [], wallet });

    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect((await h.repo.getBet(betId))!.status).toBe("lost");
    expect((await h.repo.getRound(roundId))!.status).toBe("settled");
    const round = (await h.repo.getRound(roundId))!;
    const seed = (await h.repo.getServerSeed(round.serverSeedId))!;
    expect(seed.revealed).toBe(true);
    expect((await h.repo.getActiveServerSeed())?.id).not.toBe(seed.id);
    const settled = h.published.filter((e) => e.type === "bet.settled");
    expect(settled).toHaveLength(1);
    expect(settled[0]!.payload).toMatchObject({ betId, roundId, status: "lost", multiplier: "2.50" });
    expect(wallet.balances.get(USER_ID)).toBe("100");
  });

  it("refunds placed bets of a round that never ran", async () => {
    const { roundId, betId } = await seedRound("waiting");
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    await wallet.debit({ userId: USER_ID, amount: "10", type: "bet", idempotencyKey: `bet:${betId}` });
    const engine = h.makeEngine({ bets: [], wallet });

    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect(wallet.balances.get(USER_ID)).toBe("100");
    expect(wallet.ledger.filter((e) => e.type === "bet_refund")).toMatchObject([
      { userId: USER_ID, amount: "10" },
    ]);
    expect((await h.repo.getBet(betId))!.status).toBe("cancelled");
    expect((await h.repo.getRound(roundId))!.status).toBe("settled");
    // A round that never ran stays masked: revealing its seed would also rotate
    // the seed still committed to the round about to open.
    const round = (await h.repo.getRound(roundId))!;
    expect((await h.repo.getServerSeed(round.serverSeedId))?.revealed).toBe(false);
    expect((await h.repo.getActiveServerSeed())?.id).toBe(round.serverSeedId);
    expect(h.published.filter((e) => e.type === "bet.settled")).toMatchObject([
      { payload: { status: "cancelled", payout: "0", multiplier: "1" } },
    ]);
  });

  it("replays a claimed-but-unpaid cash-out without paying twice", async () => {
    const { roundId, betId } = await seedRound("running");
    await h.repo.claimBetCashout(betId, "2", "20");
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    const engine = h.makeEngine({ bets: [], wallet });

    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect(wallet.balances.get(USER_ID)).toBe("120");
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
    // a second pass (e.g. leadership regained) replays the same idempotency key
    await h.repo.forceRoundStatus(roundId, "crashed", { startedAt: new Date().toISOString(), endedAt: new Date().toISOString() });
    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect(wallet.balances.get(USER_ID)).toBe("120");
    expect(wallet.ledger.filter((e) => e.type === "payout")).toHaveLength(1);
  });

  it("stops writing round state once the leader lease is taken over", async () => {
    const engine = h.makeEngine({ bets: [] });
    // Simulate a process that led earlier and then lost the lease. Followers
    // that never led stay unfenced; a former leader must fail closed.
    const internals = engine as unknown as {
      leaderFenced: boolean;
      leader: boolean;
      leaderLockValue: string | null;
    };
    internals.leaderFenced = true;
    internals.leader = true;
    internals.leaderLockValue = "old-lease";
    await h.redis.set(LEADER_LOCK_KEY, "new-lease");

    await expect(engine.runOneRound()).rejects.toThrow(/lease lost/);
    expect(h.repo.rounds).toHaveLength(0);
    expect(await h.redis.hgetall(ROUND_CURRENT_KEY)).toEqual({});
  });

  it("adds a live bet at most once so replay cannot double exposure", async () => {
    const engine = h.makeEngine({ bets: [] });
    const roundId = randomUUID();
    const bet = { betId: randomUUID(), userId: USER_ID, amount: "10", autoCashout: null, status: "placed" as const };

    await engine.addLiveBet(roundId, bet);
    await engine.addLiveBet(roundId, bet);

    expect(await h.redis.hlen(ROUND_BETS_KEY(roundId))).toBe(1);
    expect(await h.redis.get(ROUND_EXPOSURE_KEY(roundId))).toBe("10");
  });

  it("claims a round before sweeping so a bet that lands mid-sweep is settled", async () => {
    const { roundId, betId } = await seedRound("waiting");
    const lateBetId = randomUUID();
    h.repo.onRoundClaim = async () => {
      await h.repo.insertBet({
        id: lateBetId,
        userId: USER_ID,
        roundId,
        gameId: 1,
        amount: "5",
        autoCashout: null,
        clientSeed: "late",
        nonce: "1",
        idempotencyKey: `late-${lateBetId}`,
      });
    };
    const wallet = new FakeWalletClient({ [USER_ID]: "100" });
    await wallet.debit({ userId: USER_ID, amount: "10", type: "bet", idempotencyKey: `bet:${betId}` });
    await wallet.debit({ userId: USER_ID, amount: "5", type: "bet", idempotencyKey: `bet:${lateBetId}` });
    const engine = h.makeEngine({ bets: [], wallet });

    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect((await h.repo.getBet(betId))!.status).toBe("cancelled");
    expect((await h.repo.getBet(lateBetId))!.status).toBe("cancelled");
    expect(wallet.ledger.filter((e) => e.type === "bet_refund")).toHaveLength(2);
    expect((await h.repo.getRound(roundId))!.status).toBe("settled");
  });

  it("releases a reconciliation claim when a refund is still outstanding", async () => {
    const { roundId, betId } = await seedRound("waiting");
    const wallet = new FakeWalletClient({ [USER_ID]: "100" }, { failCredit: true });
    await wallet.debit({ userId: USER_ID, amount: "10", type: "bet", idempotencyKey: `bet:${betId}` });
    const engine = h.makeEngine({ bets: [], wallet });

    expect(await engine.reconcileInterruptedRounds()).toBe(false);
    expect((await h.repo.getRound(roundId))!.status).toBe("waiting");
    expect((await h.repo.getBet(betId))!.status).toBe("placed");

    wallet.opts.failCredit = false;
    expect(await engine.reconcileInterruptedRounds()).toBe(true);
    expect(wallet.ledger.filter((e) => e.type === "bet_refund")).toHaveLength(1);
    expect((await h.repo.getRound(roundId))!.status).toBe("settled");
  });
});

describe("crash engine leader lock ownership", () => {
  let h: Harness;

  beforeEach(async () => {
    h = new Harness();
    await h.reset();
  });

  type LockInternals = { awaitLeadership(): Promise<boolean>; renewLock(): Promise<void> };
  const internals = (engine: CrashRoundEngine): LockInternals => engine as unknown as LockInternals;

  it("stops renewing when another replica owns the lock, without touching its value", async () => {
    const engine = h.makeEngine({ bets: [] });
    expect(await internals(engine).awaitLeadership()).toBe(true);

    // The old leader's lease expired and a new replica acquired the key.
    await h.redis.del(LEADER_LOCK_KEY);
    await h.redis.set(LEADER_LOCK_KEY, "new-owner", "EX", 30, "NX");
    await internals(engine).renewLock();

    expect(engine.isLeader).toBe(false);
    expect(await h.redis.get(LEADER_LOCK_KEY)).toBe("new-owner");
    expect(h.logs.some((line) => line.includes("lost leader lock"))).toBe(true);
  });

  it("stops renewing when the renewal call fails", async () => {
    const engine = h.makeEngine({ bets: [] });
    expect(await internals(engine).awaitLeadership()).toBe(true);
    const owned = await h.redis.get(LEADER_LOCK_KEY);
    (h.redis as unknown as { eval: () => Promise<never> }).eval = async () => {
      throw new Error("redis down");
    };

    await internals(engine).renewLock();

    expect(engine.isLeader).toBe(false);
    expect(await h.redis.get(LEADER_LOCK_KEY)).toBe(owned);
    expect(h.logs.some((line) => line.includes("renewal failed") && line.includes("redis down"))).toBe(true);
  });

  it("does not release a lock another replica now owns", async () => {
    const engine = h.makeEngine({ bets: [] });
    expect(await internals(engine).awaitLeadership()).toBe(true);

    await h.redis.del(LEADER_LOCK_KEY);
    await h.redis.set(LEADER_LOCK_KEY, "new-owner", "EX", 30, "NX");
    await engine.stop();

    expect(engine.isLeader).toBe(false);
    expect(await h.redis.get(LEADER_LOCK_KEY)).toBe("new-owner");
  });

  it("releases its own lock on stop", async () => {
    const engine = h.makeEngine({ bets: [] });
    expect(await internals(engine).awaitLeadership()).toBe(true);
    expect(await h.redis.get(LEADER_LOCK_KEY)).not.toBeNull();

    await engine.stop();

    expect(await h.redis.get(LEADER_LOCK_KEY)).toBeNull();
  });
});

describe("crash engine restart recovery", () => {
  const h = new Harness();
  const ROUND_ID = "33333333-0000-4000-8000-000000000001";
  const BET_ID = "44444444-0000-4000-8000-000000000001";

  beforeEach(async () => {
    await h.reset();
  });

  function makeEngine(wallet = h.wallet): CrashRoundEngine {
    return h.makeEngine({ bets: [], wallet });
  }

  async function seedInFlight(status: "waiting" | "running") {
    const seed = await h.repo.createServerSeed(randomUUID().replace(/-/g, ""));
    const game = await h.repo.getGameByCode("crash");
    await h.repo.createRound({
      id: ROUND_ID,
      gameId: game!.id,
      roundNumber: "1",
      serverSeedId: seed.id,
      seedHash: seed.seedHash,
      clientSeed: "client",
      nonce: "1",
      crashPoint: "2",
    });
    if (status === "running") {
      await h.repo.forceRoundStatus(ROUND_ID, status, { startedAt: new Date().toISOString() });
    }
    await h.repo.insertBet({
      id: BET_ID,
      userId: USER_ID,
      roundId: ROUND_ID,
      gameId: game!.id,
      amount: "25",
      autoCashout: null,
      clientSeed: "chg",
      nonce: "1",
      idempotencyKey: "bet-recover-1",
    });
    await h.redis.hset(ROUND_CURRENT_KEY, {
      roundId: ROUND_ID, game: "crash", status, roundNumber: "1",
      serverSeedHash: seed.seedHash, crashPoint: "2", multiplier: "",
    });
    await h.redis.hset(ROUND_BETS_KEY(ROUND_ID), BET_ID, JSON.stringify({
      betId: BET_ID, userId: USER_ID, amount: "25.00000000", autoCashout: null, status: "placed",
    }));
  }

  it("voids the in-flight round, refunds the stake once, and records the audit event", async () => {
    await seedInFlight("running");
    const engine = makeEngine();

    const first = await engine.recoverInFlightRound();
    expect(first?.status).toBe("settled");
    expect((await h.repo.getRound(ROUND_ID))?.status).toBe("settled");
    expect(h.wallet.ledger).toEqual([
      { userId: USER_ID, type: "bet_refund", amount: "25", idempotencyKey: `void:${BET_ID}` },
    ]);
    expect(h.published).toContainEqual({
      type: "round.settled",
      payload: { roundId: ROUND_ID, game: "crash", voided: true },
    });
    expect(h.published.some((e) => e.type === "bet.settled" && e.payload.status === "cancelled")).toBe(true);

    // Replaying recovery on a settled round is a no-op: no second refund.
    expect(await engine.recoverInFlightRound()).toBeNull();
    expect(h.wallet.ledger).toHaveLength(1);
  });

  it("leaves the stake placed when the refund fails so reconciliation can retry", async () => {
    await seedInFlight("waiting");
    const wallet = new FakeWalletClient({}, { failCredit: true });
    const engine = makeEngine(wallet);

    await engine.recoverInFlightRound();
    expect(wallet.ledger).toHaveLength(0);
    expect(h.published.some((e) => e.type === "bet.settled" && e.payload.status === "cancelled")).toBe(false);
    // The round is still closed so a new one can start; the bet remains visible
    // to the reconciliation job with its stable key.
    expect((await h.repo.getRound(ROUND_ID))?.status).toBe("settled");
  });
});
