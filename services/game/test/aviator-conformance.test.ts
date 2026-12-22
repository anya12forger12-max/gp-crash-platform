import { describe, it, expect, beforeEach } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { gameEnvSchema, type GameEnv } from "../src/env.js";
import { buildGameService } from "../src/app.js";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";
import { serverSeedHash } from "@gp/shared-types";

const env: GameEnv = gameEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DATABASE_URL: "postgres://gp:gp_dev_password@localhost:5432/gp",
  WALLET_URL: "http://localhost:3002",
});

const CONFIG: RoundEngineConfig = {
  gameCode: "crash",
  bettingWindowMs: 10,
  tickIntervalMs: 100,
  houseEdge: 0.01,
  minBet: "1",
  maxBet: "100",
  maxPayout: "1000000",
  gapMs: 1,
};

const USER = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const auth = { "x-user-id": USER };

interface Published { type: string; payload: Record<string, unknown> }

describe("Aviator conformance", () => {
  let repo: FakeGameRepository;
  let redis: TypeRedis;
  let wallet: FakeWalletClient;
  let published: Published[];

  beforeEach(async () => {
    repo = new FakeGameRepository();
    repo.config.set("max_bet", "100");
    redis = new RedisMock() as unknown as TypeRedis;
    await redis.flushall();
    wallet = new FakeWalletClient({ [USER]: "1000", [OTHER]: "1000" });
    published = [];
  });

  const build = async () => {
    // Virtual clock: a full crash round advances in a few event-loop ticks,
    // exactly as the engine's other lifecycle tests do.
    let t = 0;
    const base = Date.now();
    const engine = new CrashRoundEngine({
      repo, redis, config: CONFIG, wallet,
      now: () => base + t,
      sleep: async (ms) => { await new Promise((r) => setTimeout(r, 0)); t += ms; },
      publish: async (t, p) => { published.push({ type: t, payload: p }); return { streamKey: `events:${t}`, id: "1" }; },
      publishChannel: async () => undefined,
    });
    const app = await buildGameService({
      env, repo, redis, engine, wallet,
      publish: async (t, p) => { published.push({ type: t, payload: p }); return { streamKey: `events:${t}`, id: "1" }; },
    });
    return { app, engine };
  };

  it("accepts the web stopRules shape and the original flat shape, exposing both view styles", async () => {
    const { app } = await build();
    const web = await app.inject({
      method: "POST",
      url: "/v1/games/crash/auto-sessions",
      headers: auth,
      payload: {
        panel: "f", amount: "10", rounds: 5, autoCashout: "2.00",
        stopRules: { balanceBelow: "20", singleWinAbove: "50", totalLossLimit: "100" },
      },
    });
    expect(web.statusCode).toBe(200);
    const webSession = web.json().data.session;
    expect(webSession).toMatchObject({
      panel: "f", amount: "10", status: "active",
      roundsLeft: 5, roundsRemaining: 5, roundsTotal: 5,
      autoCashout: "2.00",
    });
    expect(webSession.stopRules).toEqual({ balanceBelow: "20", singleWinAbove: "50", totalLossLimit: "100" });

    const flat = await app.inject({
      method: "POST",
      url: "/v1/games/crash/auto-sessions",
      headers: auth,
      payload: {
        panel: "s", amount: "20", rounds: 3,
        targetMultiplier: "1.5", stopOnLoss: true, stopProfit: "40",
      },
    });
    expect(flat.statusCode).toBe(200);
    expect(flat.json().data.session).toMatchObject({
      panel: "s", targetMultiplier: "1.5", stopOnLoss: true, stopProfit: "40", roundsLeft: 3,
    });

    const list = await app.inject({ method: "GET", url: "/v1/games/crash/auto-sessions", headers: auth });
    expect(list.json().data.items).toHaveLength(2);
    await app.close();
  });

  it("rejects zero/negative money, out-of-range rounds, a second session per panel and a combined cap", async () => {
    const { app } = await build();
    const post = (payload: object) => app.inject({
      method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth, payload,
    });
    expect((await post({ panel: "f", amount: "0", rounds: 1 })).statusCode).toBe(400);
    expect((await post({ panel: "f", amount: "-5", rounds: 1 })).statusCode).toBe(400);
    expect((await post({ panel: "f", amount: "10", rounds: 0 })).statusCode).toBe(400);
    expect((await post({ panel: "f", amount: "10", rounds: 1001 })).statusCode).toBe(400);
    expect((await post({ panel: "f", amount: "10", rounds: 2, stopRules: { totalLossLimit: "0" } })).statusCode).toBe(400);

    expect((await post({ panel: "f", amount: "60", rounds: 2 })).statusCode).toBe(200);
    const secondPanel = await post({ panel: "s", amount: "40", rounds: 2 });
    expect(secondPanel.statusCode).toBe(200); // 60 + 40 == maxBet
    const overCap = await post({ panel: "f", amount: "10", rounds: 2 });
    expect(overCap.statusCode).toBe(409); // one active session per panel
    const list = await app.inject({ method: "GET", url: "/v1/games/crash/auto-sessions", headers: auth });
    expect(list.json().data.items).toHaveLength(2);
    await app.close();
  });

  it("replays identical create and stop requests with the original session", async () => {
    const { app } = await build();
    const payload = {
      panel: "f", amount: "20", rounds: 3, autoCashout: "2.00",
      stopRules: { totalLossLimit: "50" },
    };
    const first = await app.inject({ method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth, payload });
    expect(first.statusCode).toBe(200);
    const id = first.json().data.session.id as string;
    const replay = await app.inject({ method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth, payload });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.session.id).toBe(id);

    const stopUrl = `/v1/games/crash/auto-sessions/${id}/stop`;
    const stopped = await app.inject({ method: "POST", url: stopUrl, headers: auth });
    expect(stopped.statusCode).toBe(200);
    const stopReplay = await app.inject({ method: "POST", url: stopUrl, headers: auth });
    expect(stopReplay.statusCode).toBe(200);
    expect(stopReplay.json().data.session.id).toBe(id);
    expect(stopReplay.json().data.session.status).toBe("stopped");
    const list = await app.inject({ method: "GET", url: "/v1/games/crash/auto-sessions", headers: auth });
    expect(list.json().data.items).toHaveLength(1);
    await app.close();
  });

  it("enforces the combined cap across two different users' panels on the same user", async () => {
    const { app } = await build();
    await repo.createAutoSession({
      id: "00000000-0000-4000-8000-000000000001", userId: USER, panel: "f", amount: "70",
      autoCashout: null, targetMultiplier: null, rounds: 2, stopOnLoss: false, stopProfit: null,
      balanceBelow: null, singleWinAbove: null, totalLossLimit: null,
    });
    const res = await app.inject({
      method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth,
      payload: { panel: "s", amount: "40", rounds: 2 },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BET_LIMIT");
    await app.close();
  });

  it("requires auth and ownership for reads and stops", async () => {
    const { app } = await build();
    expect((await app.inject({ method: "GET", url: "/v1/games/crash/auto-sessions" })).statusCode).toBe(401);
    const created = await app.inject({
      method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth,
      payload: { panel: "f", amount: "10", rounds: 2 },
    });
    const id = created.json().data.session.id as string;
    const other = { "x-user-id": OTHER };
    expect((await app.inject({ method: "GET", url: "/v1/games/crash/auto-sessions", headers: other })).json().data.items).toHaveLength(0);
    const forbidden = await app.inject({ method: "POST", url: `/v1/games/crash/auto-sessions/${id}/stop`, headers: other });
    expect(forbidden.statusCode).toBe(403);
    const mine = await app.inject({ method: "POST", url: `/v1/games/crash/auto-sessions/${id}/stop`, headers: auth });
    expect(mine.json().data.session.status).toBe("stopped");
    expect((await repo.getAutoSession(id))!.status).toBe("stopped");
    await app.close();
  });

  it("places one deterministic, wallet-debited bet per session at the waiting boundary with the right panel", async () => {
    const { app, engine } = await build();
    for (const panel of ["f", "s"] as const) {
      await app.inject({
        method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth,
        payload: { panel, amount: "10", rounds: 2, autoCashout: "2" },
      });
    }
    const round = await engine.runOneRound();
    const bets = await repo.listRoundBets(round.roundId);
    expect(bets).toHaveLength(2);
    expect(new Set(bets.map((b) => b.panel))).toEqual(new Set(["f", "s"]));
    for (const bet of bets) {
      const session = repo.autoSessions.find((s) => s.panel === bet.panel)!;
      expect(bet.idempotencyKey).toBe(`auto:${session.id}:${round.roundId}`);
      expect(bet.autoCashout).toBe("2");
    }
    // The wallet was debited once per session with the derived key, and no
    // session may claim the same round twice.
    expect(wallet.ledger.filter((e) => e.type === "bet")).toHaveLength(2);
    expect(await repo.claimAutoSessionRound(repo.autoSessions[0]!.id, round.roundId)).toBeNull();
    await app.close();
  });

  it("stops a session on insufficient funds without inventing a wallet credit", async () => {
    wallet = new FakeWalletClient({ [USER]: "0" });
    const { app, engine } = await build();
    await app.inject({
      method: "POST", url: "/v1/games/crash/auto-sessions", headers: auth,
      payload: { panel: "f", amount: "10", rounds: 5 },
    });
    const session = repo.autoSessions[0]!;
    await engine.runOneRound();
    expect((await repo.getAutoSession(session.id))!.status).toBe("failed");
    expect(repo.autoSessionTransitions.some((t) => t.entityId === session.id && t.reason === "insufficient_funds")).toBe(true);
    expect(repo.bets).toHaveLength(0);
    await app.close();
  });

  it("applies original and web stop rules from actual round results", async () => {
    const cases = [
      [{ stopOnLoss: true }, "stop_on_loss"],
      [{ stopProfit: "5" }, "stop_profit"],
      [{ stopRules: { totalLossLimit: "5" } }, "total_loss_limit"],
      [{ stopRules: { balanceBelow: "5" } }, "balance_below"],
      [{ stopRules: { singleWinAbove: "5" } }, "single_win_above"],
    ] as const;
    for (const [index, [rules, expectedReason]] of cases.entries()) {
      const suffix = String(index + 1).padStart(2, "0");
      const session = await repo.createAutoSession({
        id: `00000000-0000-4000-8000-0000000000${suffix}`,
        userId: USER, panel: "f", amount: "10", autoCashout: null, targetMultiplier: null,
        rounds: 5,
        stopOnLoss: "stopOnLoss" in rules, stopProfit: "stopProfit" in rules ? rules.stopProfit : null,
        balanceBelow: "stopRules" in rules ? (rules.stopRules as { balanceBelow?: string }).balanceBelow ?? null : null,
        singleWinAbove: "stopRules" in rules ? (rules.stopRules as { singleWinAbove?: string }).singleWinAbove ?? null : null,
        totalLossLimit: "stopRules" in rules ? (rules.stopRules as { totalLossLimit?: string }).totalLossLimit ?? null : null,
      });
      const roundId = `10000000-0000-4000-8000-0000000000${suffix}`;
      const roundProfit = expectedReason === "single_win_above" || expectedReason === "stop_profit" ? "8" : "-8";
      const updated = await repo.completeAutoSessionRound(session.id, roundId, roundProfit);
      expect(updated!.status).toBe("stopped");
      expect(repo.autoSessionTransitions.some((t) => t.entityId === session.id && t.reason === expectedReason)).toBe(true);
      // Replaying the same round must not double-count or stop twice.
      const replay = await repo.completeAutoSessionRound(session.id, roundId, roundProfit);
      expect(replay!.profit).toBe(updated!.profit);
      expect(replay!.roundsPlayed).toBe(1);
    }
  });

  it("keeps seeds masked until settlement, then reveals the full verification triple", async () => {
    const { app, engine } = await build();
    const first = await engine.runOneRound();
    const afterFirst = repo.rounds[0]!;
    for (const event of published) {
      if (event.type === "round.waiting" || event.type === "round.started" || event.type === "round.tick" || event.type === "round.crashed") {
        expect(event.payload).not.toHaveProperty("serverSeed");
        expect(event.payload).not.toHaveProperty("clientSeed");
        expect(event.payload).not.toHaveProperty("nonce");
      }
    }
    expect(first.serverSeedHash).toBe(serverSeedHash((await repo.getServerSeed(afterFirst.serverSeedId))!.seed));
    expect((await repo.getServerSeed(afterFirst.serverSeedId))!.revealed).toBe(true);
    const revealEvents = published.filter((event) => event.type === "round.revealed");
    expect(revealEvents).toHaveLength(1);
    expect(revealEvents[0]!.payload).toMatchObject({
      roundId: afterFirst.id,
      serverSeedHash: first.serverSeedHash,
      serverSeed: (await repo.getServerSeed(afterFirst.serverSeedId))!.seed,
      clientSeed: afterFirst.clientSeed,
      nonce: Number(afterFirst.nonce),
      crashPoint: afterFirst.crashPoint,
    });
    // The reveal must follow the public crash, not announce a pending round.
    expect(published.findIndex((event) => event.type === "round.crashed")).toBeLessThan(
      published.findIndex((event) => event.type === "round.revealed"),
    );
    const verify = await app.inject({ method: "GET", url: `/v1/games/fairness/verify/${afterFirst.id}` });
    expect(verify.json().data).toMatchObject({
      serverSeed: (await repo.getServerSeed(afterFirst.serverSeedId))!.seed,
      serverSeedHash: first.serverSeedHash,
      clientSeed: afterFirst.clientSeed,
      nonce: Number(afterFirst.nonce),
      crashPoint: afterFirst.crashPoint,
    });

    const second = await engine.runOneRound();
    expect(second.serverSeedHash).not.toBe(first.serverSeedHash);
    expect(repo.rounds[1]!.serverSeedId).not.toBe(repo.rounds[0]!.serverSeedId);
    await app.close();
  });

  it("appends only legal round transitions and rejects illegal ones", async () => {
    const { engine } = await build();
    const round = await engine.runOneRound();
    const stored = (await repo.getRound(round.roundId))!;
    expect((await repo.listRoundTransitions(round.roundId)).map((t) => `${t.fromStatus}->${t.toStatus}`)).toEqual([
      "waiting->running", "running->crashed", "crashed->settled",
    ]);
    expect(stored.status).toBe("settled");
    await expect(repo.setRoundStatus(round.roundId, "running")).rejects.toThrow(/illegal round transition/);
    expect((await repo.listRoundTransitions(round.roundId))).toHaveLength(3);
  });
});
