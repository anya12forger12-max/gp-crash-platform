import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import {
  computeCrashPoint,
  decodeAviatorCursor,
  encodeAviatorCursor,
  serverSeedHash,
} from "@gp/shared-types";
import { buildGameService } from "../src/app.js";
import { CrashRoundEngine, type RoundEngineConfig } from "../src/engine.js";
import { gameEnvSchema, type GameEnv } from "../src/env.js";
import { FakeGameRepository } from "./fake-repo.js";
import { FakeWalletClient } from "./fake-wallet.js";

const env: GameEnv = gameEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DATABASE_URL: "postgres://gp:gp_dev_password@localhost:5432/gp",
  WALLET_URL: "http://localhost:3002",
});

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
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002";
const SEED = "bb".repeat(32);

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

describe("prompt 1 player REST adapter", () => {
  let repo: FakeGameRepository;
  let redis: TypeRedis;
  let app: Awaited<ReturnType<typeof buildGameService>>;

  beforeEach(async () => {
    repo = new FakeGameRepository();
    redis = makeRedis();
    await redis.flushall();
  });

  afterEach(async () => {
    await app?.close();
  });

  async function build() {
    const wallet = new FakeWalletClient({ [USER_ID]: "250.00000000" });
    const engine = new CrashRoundEngine({
      repo,
      redis,
      config: ENGINE_CONFIG,
      wallet,
      publish: async (type) => ({ streamKey: `events:${type}`, id: "1" }),
    });
    app = await buildGameService({ env, repo, redis, engine, wallet });
    return app;
  }

  const auth = { "x-user-id": USER_ID, "x-request-id": "req-adapter-1" };

  async function seedRound(roundNumber: string, status: "waiting" | "crashed" | "settled", createdAt?: string) {
    const serverSeed = await repo.createServerSeed(SEED);
    const row = await repo.createRound({
      id: randomUUID(),
      gameId: 1,
      roundNumber,
      serverSeedId: serverSeed.id,
      seedHash: serverSeed.seedHash,
      clientSeed: "client-a",
      nonce: roundNumber,
      crashPoint: "2.50",
    });
    // Test-only setup: seed the durable row in the requested state. The public
    // setter enforces the game's real lifecycle; these fixtures start directly
    // at the state under test.
    await repo.forceRoundStatus(row.id, status);
    if (createdAt) row.createdAt = createdAt;
    return { row, serverSeed };
  }

  it("returns balance, limits and persisted settings from /me", async () => {
    await build();
    const saved = { sound: false, language: "hi", theme: "light" as const };
    const put = await app.inject({ method: "PUT", url: "/v1/aviator/settings", headers: auth, payload: saved });
    expect(put.statusCode).toBe(200);
    expect(put.json().data).toEqual(saved);
    expect(put.json().request_id).toBe("req-adapter-1");

    const res = await app.inject({ method: "GET", url: "/v1/aviator/me", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      playerId: USER_ID,
      currency: "INR",
      balance: "250.00000000",
      limits: { minBet: "1.00000000", maxBet: "1000000.00000000", maxWin: "1000000.00000000" },
      settings: saved,
    });
  });

  it("rejects a protected read without a player identity", async () => {
    await build();
    const res = await app.inject({ method: "GET", url: "/v1/aviator/bets" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    expect(res.json().error.details.platformCode).toBeTruthy();
  });

  it("never reveals the crash point or server seed for a live round", async () => {
    await build();
    const { row } = await seedRound("1", "waiting");
    const res = await app.inject({ method: "GET", url: `/v1/aviator/rounds/${row.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.state).toBe("BETTING");
    expect(res.json().data.crashPoint).toBeUndefined();
    expect(res.json().data.serverSeed).toBeUndefined();
  });

  it("reveals the committed seed and outcome only after settlement", async () => {
    await build();
    const { row } = await seedRound("2", "settled");
    await repo.revealServerSeed(row.serverSeedId);
    const res = await app.inject({ method: "GET", url: `/v1/aviator/rounds/${row.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.state).toBe("SETTLING");
    expect(res.json().data.crashPoint).toBe("2.50");
    expect(res.json().data.serverSeed).toBe(SEED);
  });

  it("paginates settled rounds with collection-bound cursors", async () => {
    await build();
    await seedRound("1", "crashed", "2026-01-01T00:00:00.000Z");
    await seedRound("2", "settled", "2026-01-02T00:00:00.000Z");
    await seedRound("3", "crashed", "2026-01-03T00:00:00.000Z");

    const first = await app.inject({ method: "GET", url: "/v1/aviator/rounds?limit=2" });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.items).toHaveLength(2);
    const cursor = first.json().data.nextCursor as string;
    expect(decodeAviatorCursor(cursor, "rounds")).not.toBeNull();

    const second = await app.inject({ method: "GET", url: `/v1/aviator/rounds?limit=2&cursor=${encodeURIComponent(cursor)}` });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.items).toHaveLength(1);
    expect(second.json().data.nextCursor).toBeNull();

    const wrongCollection = encodeAviatorCursor({ v: 1, kind: "bets", id: randomUUID(), createdAt: "2026-01-01T00:00:00.000Z" });
    const rejected = await app.inject({ method: "GET", url: `/v1/aviator/rounds?cursor=${encodeURIComponent(wrongCollection)}` });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects malformed cursor fields before they reach a typed column", async () => {
    await build();
    await seedRound("5", "crashed", "2026-01-05T00:00:00.000Z");

    // The cursor is unsigned base64 JSON: a client can put any string in `id`
    // or `createdAt`. Postgres would reject those casts with a driver error
    // (and a 500), so the adapter has to validate them first.
    const badRoundCursors = [
      encodeAviatorCursor({ v: 1, kind: "rounds", id: "not-a-uuid", createdAt: "2026-01-05T00:00:00.000Z" }),
      encodeAviatorCursor({ v: 1, kind: "rounds", id: randomUUID(), createdAt: "not-a-date" }),
    ];
    for (const cursor of badRoundCursors) {
      const res = await app.inject({ method: "GET", url: `/v1/aviator/rounds?cursor=${encodeURIComponent(cursor)}` });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe("VALIDATION_FAILED");
    }

    const badBetCursor = encodeAviatorCursor({ v: 1, kind: "bets", id: "not-a-uuid", createdAt: "2026-01-05T00:00:00.000Z" });
    const bets = await app.inject({ method: "GET", url: `/v1/aviator/bets?cursor=${encodeURIComponent(badBetCursor)}`, headers: auth });
    expect(bets.statusCode).toBe(422);
    expect(bets.json().error.code).toBe("VALIDATION_FAILED");

    const badTopCursors = [
      encodeAviatorCursor({ v: 1, kind: "top", id: "not-a-uuid", createdAt: "2026-01-05T00:00:00.000Z", multiplier: "2.50", payout: "25.00000000" }),
      encodeAviatorCursor({ v: 1, kind: "top", id: randomUUID(), createdAt: "not-a-date", multiplier: "2.50", payout: "25.00000000" }),
    ];
    for (const cursor of badTopCursors) {
      const res = await app.inject({ method: "GET", url: `/v1/aviator/stats/top?cursor=${encodeURIComponent(cursor)}` });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("filters settled rounds by an inclusive ISO range and normalises offsets", async () => {
    await build();
    await seedRound("10", "crashed", "2026-01-01T00:00:00.000Z");
    const jan2 = await seedRound("11", "crashed", "2026-01-02T00:00:00.000Z");
    await seedRound("12", "settled", "2026-01-03T00:00:00.000Z");

    // +05:30 is the previous UTC day at 18:30, so this starts exactly at the
    // second round's instant. The adapter must normalise it before SQL.
    const res = await app.inject({
      method: "GET",
      url: `/v1/aviator/rounds?from=${encodeURIComponent("2026-01-02T05:30:00+05:30")}&to=${encodeURIComponent("2026-01-02T23:59:59.999Z")}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.items.map((item: { roundId: string }) => item.roundId)).toEqual([jan2.row.id]);
    expect(res.json().data.items).toHaveLength(1);

    // Both bounds are inclusive, not half-open.
    const exact = await app.inject({
      method: "GET",
      url: `/v1/aviator/rounds?from=${encodeURIComponent("2026-01-02T00:00:00.000Z")}&to=${encodeURIComponent("2026-01-02T00:00:00.000Z")}`,
    });
    expect(exact.statusCode).toBe(200);
    expect(exact.json().data.items.map((item: { roundId: string }) => item.roundId)).toEqual([jan2.row.id]);

    // Values Date.parse accepts but Postgres rejects must stop at the schema,
    // not become a driver error and a 500.
    for (const value of ["2026-02-30T00:00:00.000Z", "2026-01-01", "0", "2026"]) {
      const bad = await app.inject({ method: "GET", url: `/v1/aviator/rounds?from=${encodeURIComponent(value)}` });
      expect(bad.statusCode, value).toBe(422);
      expect(bad.json().error.code).toBe("VALIDATION_FAILED");
    }
    const inverted = await app.inject({
      method: "GET",
      url: `/v1/aviator/rounds?from=${encodeURIComponent("2026-01-03T00:00:00.000Z")}&to=${encodeURIComponent("2026-01-01T00:00:00.000Z")}`,
    });
    expect(inverted.statusCode).toBe(422);
  });

  it("returns Aviator reference error requestId", async () => {
    await build();
    const res = await app.inject({ method: "GET", url: "/v1/aviator/bets", headers: { "x-request-id": "req-7c21" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.requestId).toBe("req-7c21");
    expect(res.json().request_id).toBe("req-7c21");

    // A direct service call without the gateway's header still gets a stable
    // non-empty correlation id rather than `error.requestId: ""`.
    const direct = await app.inject({ method: "GET", url: "/v1/aviator/bets" });
    expect(direct.statusCode).toBe(401);
    expect(direct.json().error.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(direct.json().request_id).toBe(direct.json().error.requestId);
  });

  it("binds a bet read to the JWT subject", async () => {
    await build();
    const { row: round } = await seedRound("4", "crashed");
    const inserted = await repo.insertBet({
      id: randomUUID(),
      userId: USER_ID,
      roundId: round.id,
      gameId: 1,
      amount: "10",
      autoCashout: null,
      clientSeed: "client-a",
      nonce: "1",
      idempotencyKey: randomUUID(),
      panel: "s",
    });

    const denied = await app.inject({
      method: "GET",
      url: `/v1/aviator/bets/${inserted.id}`,
      headers: { "x-user-id": OTHER_USER_ID },
    });
    expect(denied.statusCode).toBe(404);

    const allowed = await app.inject({ method: "GET", url: `/v1/aviator/bets/${inserted.id}`, headers: auth });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().data).toMatchObject({ betId: inserted.id, panel: 2, stake: "10.00000000", cashedAt: null, payout: "0.00000000", status: "placed" });
    expect([1, 2]).toContain(allowed.json().data.panel);
  });

  it("recomputes fairness with the authoritative house edge", async () => {
    await build();
    const nonce = 7;
    const expected = computeCrashPoint(SEED, "client-a", nonce, 0.01).toFixed(2);
    const res = await app.inject({
      method: "POST",
      url: "/v1/aviator/fairness/verify",
      payload: { serverSeed: SEED, clientSeed: "client-a", nonce },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      seedHash: serverSeedHash(SEED),
      crashPoint: expected,
      algorithm: "hmac-sha256-v1",
    });
  });

  it("returns in-window wins even when older global wins outrank them", async () => {
    await build();
    const { row: round } = await seedRound("6", "crashed");
    for (let i = 0; i < 60; i++) {
      const oldBet = await repo.insertBet({
        id: randomUUID(), userId: USER_ID, roundId: round.id, gameId: 1, amount: "1",
        autoCashout: null, clientSeed: "client-a", nonce: String(i), idempotencyKey: randomUUID(),
      });
      oldBet.status = "cashed_out";
      oldBet.cashoutMultiplier = String(100 - i);
      oldBet.payout = String(100 - i);
      oldBet.createdAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
    }
    const recentBet = await repo.insertBet({
      id: randomUUID(), userId: USER_ID, roundId: round.id, gameId: 1, amount: "10",
      autoCashout: null, clientSeed: "client-a", nonce: "recent", idempotencyKey: randomUUID(),
    });
    recentBet.status = "cashed_out";
    recentBet.cashoutMultiplier = "2.50";
    recentBet.payout = "25";
    recentBet.createdAt = new Date().toISOString();

    const res = await app.inject({ method: "GET", url: "/v1/aviator/stats/top?period=day" });
    expect(res.json().data.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ betId: recentBet.id }),
    ]));
  });

  it("publishes masked top wins and play-money rules", async () => {
    await build();
    const { row: round } = await seedRound("5", "crashed");
    const bet = await repo.insertBet({
      id: randomUUID(),
      userId: USER_ID,
      roundId: round.id,
      gameId: 1,
      amount: "10",
      autoCashout: "2.50",
      clientSeed: "client-a",
      nonce: "1",
      idempotencyKey: randomUUID(),
    });
    bet.status = "cashed_out";
    bet.cashoutMultiplier = "2.50";
    bet.payout = "25";

    const wins = await app.inject({ method: "GET", url: "/v1/aviator/stats/top?period=day" });
    expect(wins.statusCode).toBe(200);
    expect(wins.json().data.items[0]).toMatchObject({ betId: bet.id, multiplier: "2.50", payout: "25.00000000" });
    expect(wins.json().data.items[0].username).not.toContain(USER_ID);

    const rules = await app.inject({ method: "GET", url: "/v1/aviator/rules" });
    expect(rules.statusCode).toBe(200);
    expect(rules.json().data.houseEdge).toBe("0.0100");
    expect(rules.json().data.rules.join(" ")).toContain("play-money");
  });
});
