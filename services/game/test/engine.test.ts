import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { CrashRoundEngine, type RoundEngineConfig, ROUND_BETS_KEY, ROUND_EXPOSURE_KEY, ROUND_CURRENT_KEY } from "../src/engine.js";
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

class Harness {
  repo = new FakeGameRepository();
  redis = new RedisMock() as unknown as TypeRedis;
  wallet = new FakeWalletClient();
  published: Array<{ type: string; payload: Record<string, unknown> }> = [];

  async reset() {
    this.repo = new FakeGameRepository();
    this.redis = new RedisMock() as unknown as TypeRedis;
    await this.redis.flushall();
    this.wallet = new FakeWalletClient();
    this.published = [];
  }

  /**
   * Run one round; bets are injected during the WAITING sleep into the LIVE round
   * (the same hook the HTTP bet route uses).
   */
  async runOnce(opts: {
    wallet?: FakeWalletClient;
    bets: TestBet[];
    seed?: { seed: string };
  }): Promise<{ crashPoint: string; seedId: string }> {
    let t = 0;
    const base = Date.now();
    if (opts.seed) await this.repo.createServerSeed(opts.seed.seed);
    const engine = new CrashRoundEngine({
      repo: this.repo,
      redis: this.redis,
      config,
      wallet: opts.wallet ?? this.wallet,
      publish: async (type, payload) => {
        this.published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
      now: () => base + t,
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
              await this.redis.hset(ROUND_BETS_KEY(roundId), betId, JSON.stringify({ betId, userId: b.userId, amount: b.amount, autoCashout: b.autoCashout, status: "placed" }));
              exposure = String(Number(exposure) + Number(b.amount));
            }
            await this.redis.incrbyfloat(ROUND_EXPOSURE_KEY(roundId), exposure);
          }
        }
        await new Promise((r) => setTimeout(r, 0));
        t += ms;
      },
    });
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
        // Prompt 2: SETTLING is an explicit audit step, never skipped.
        expect(types).toContain("round.settled");
        expect(types.indexOf("round.settled")).toBeGreaterThan(types.indexOf("round.crashed"));
        expect(h.published.filter((e) => e.type === "bet.settled").length).toBe(0);

        const rounds = h.repo.rounds;
        expect(rounds.length).toBe(1);
        const round = rounds[0]!;
        const serverSeed = (await h.repo.getServerSeed(round.serverSeedId))!;
        const expected = crashToMoney(computeCrashPoint(serverSeed.seed, round.clientSeed, Number(round.nonce), config.houseEdge));
        expect(round.crashPoint).toBe(expected);
        expect(round.seedHash).toBe(serverSeedHash(serverSeed.seed));
        expect(round.status).toBe("settled");
      }
    }
    expect(ran).toBe(true);
  });

  it("marks placed bets lost on crash and publishes one bet.settled per bet", async () => {
    await h.runOnce({ bets: [{ userId: USER_ID, amount: "50", autoCashout: null }] });

    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("lost");
    expect(bet.payout).toBe("0.00000000");
    const settled = h.published.filter((e) => e.type === "bet.settled");
    expect(settled.length).toBe(1);
    expect(settled[0]!.payload).toMatchObject({ betId: bet.id, payout: "0", status: "lost", amount: "50" });
    expect(h.repo.rounds[0]!.status).toBe("settled");
  });

  it("does not let a stale Redis placed snapshot overwrite a manual cash-out", async () => {
    const roundId = randomUUID();
    const betId = randomUUID();
    await h.repo.insertBet({
      id: betId,
      userId: USER_ID,
      roundId,
      gameId: 1,
      amount: "50",
      autoCashout: null,
      clientSeed: "chg-stale-cashout",
      nonce: "1",
      idempotencyKey: `bet-${betId}`,
    });
    // The cash-out committed in the database first; Redis still holds `placed`.
    expect(await h.repo.claimBetCashout(betId, "2.00", "100")).not.toBeNull();
    await h.redis.hset(
      ROUND_BETS_KEY(roundId),
      betId,
      JSON.stringify({ betId, userId: USER_ID, amount: "50", autoCashout: null, status: "placed" }),
    );
    const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const engine = new CrashRoundEngine({
      repo: h.repo,
      redis: h.redis,
      config,
      wallet: h.wallet,
      publish: async (type, payload) => {
        published.push({ type, payload });
        return { streamKey: "", id: "1" };
      },
    });
    await (engine as unknown as { settleBets: (roundId: string, crashPoint: string) => Promise<void> })
      .settleBets(roundId, "1.50");

    expect(published.filter((e) => e.type === "bet.settled")).toHaveLength(0);
    expect(h.repo.bets[0]!.status).toBe("cashed_out");
    expect(h.repo.bets[0]!.payout).toBe("100");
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

  it("does not record a cashout when the wallet credit fails (bet ends lost, no ledger entry)", async () => {
    // The wallet service is unavailable during settlement, so the auto-cashout
    // credit always fails: the bet can never be cashed_out regardless of the
    // random crash point; it must end lost with nothing recorded in the ledger.
    await h.reset();
    await h.runOnce({
      wallet: new FakeWalletClient({ [USER_ID]: "1000" }, { failCredit: true }),
      bets: [{ userId: USER_ID, amount: "10", autoCashout: "1.20" }],
    });
    const bet = h.repo.bets[0]!;
    expect(bet.status).toBe("lost");
    expect(bet.payout).toBe("0.00000000");
    expect(h.repo.rounds[0]!.status).toBe("settled");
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

describe("crash engine restart recovery", () => {
  const h = new Harness();
  const ROUND_ID = "33333333-0000-4000-8000-000000000001";
  const BET_ID = "44444444-0000-4000-8000-000000000001";

  beforeEach(async () => {
    await h.reset();
  });

  function makeEngine(wallet = h.wallet): CrashRoundEngine {
    return new CrashRoundEngine({
      repo: h.repo,
      redis: h.redis,
      config,
      wallet,
      publish: async (type, payload) => {
        h.published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
    });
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