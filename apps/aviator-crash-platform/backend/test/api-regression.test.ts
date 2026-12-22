import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { createRestApi } from "../src/api.js";
import { computeCrashPoint, serverSeedHash } from "../src/fairness.js";
import { DEFAULT_CONFIG, type GameConfig } from "../src/types.js";

/* Regression gates for REST API defects: limits exposure, cursor pagination,
   validation errors, top wins, fairness verification, reports, admin actions,
   operator wallet tombstones and env-authoritative downloads. */

const ADMIN_KEY = "api-regression-admin-key-0123456789";
const OPERATOR_SECRET = "api-regression-operator-secret-0123456789";

interface ApiHarness {
  baseUrl: string;
  db: CrashDatabase;
  wallet: WalletService;
  engine: GameEngine;
  config: GameConfig;
  close: () => Promise<void>;
}

async function startApi(
  configOverrides: Partial<GameConfig> = {},
  env: Record<string, string | undefined> = {},
): Promise<ApiHarness> {
  const previous = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!previous.has(key)) previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  setEnv("ADMIN_API_KEY", ADMIN_KEY);
  setEnv("OPERATOR_WEBHOOK_SECRET", OPERATOR_SECRET);
  setEnv("RATE_LIMIT_API_MAX", "1000");
  setEnv("RATE_LIMIT_ADMIN_MAX", "1000");
  setEnv("RATE_LIMIT_FAIRNESS_MAX", "1000");
  setEnv("RATE_LIMIT_DOWNLOAD_MAX", "1000");
  setEnv("RATE_LIMIT_OPERATOR_MAX", "1000");
  setEnv("RATE_LIMIT_MAX", "10000");
  setEnv("ALLOW_CLIENT_OPERATOR", undefined);
  for (const [key, value] of Object.entries(env)) setEnv(key, value);

  const restoreEnv = () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op_default", name: "Test operator", wallet_url: "internal://play" });
  for (const id of ["player_1", "player_2"]) {
    db.upsertPlayer({ id, operator_id: "op_default", currency: "INR", display_name: id });
  }
  const wallet = new WalletService(db, {
    "op_default:player_1": "1000.00",
    "op_default:player_2": "500.00",
  });
  const config: GameConfig = {
    ...DEFAULT_CONFIG,
    houseEdge: "0.02",
    bettingWindowMs: 4321,
    crashMax: 500,
    ...configOverrides,
  };
  const engine = new GameEngine(db, wallet, config);
  const app = createRestApi({
    db,
    engine,
    wallet,
    config,
    operatorId: "op_default",
    currency: "INR",
  });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    db,
    wallet,
    engine,
    config,
    close: async () => {
      engine.shutdown();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      restoreEnv();
    },
  };
}

function insertRound(
  db: CrashDatabase,
  overrides: Partial<Parameters<CrashDatabase["insertRound"]>[0]> = {},
): string {
  const id = overrides.id ?? randomUUID();
  db.insertRound({
    id,
    operatorId: "op_default",
    roomId: "room1",
    serverSeed: "s".repeat(40),
    clientSeed: "client-seed",
    nonce: 1,
    houseEdge: "0.02",
    seedHash: serverSeedHash("s".repeat(40)),
    ...overrides,
  });
  return id;
}

function insertBet(
  db: CrashDatabase,
  input: {
    roundId: string;
    id?: string;
    playerId?: string;
    operatorId?: string;
    panel?: 1 | 2;
    reqId?: string;
    stake?: string;
    status?: "placed" | "won" | "lost" | "void";
    payout?: string;
    isDemo?: boolean;
    placedAt?: string;
    cashedMult?: string;
  },
): string {
  const id = input.id ?? randomUUID();
  db.insertBet({
    id,
    roundId: input.roundId,
    operatorId: input.operatorId ?? "op_default",
    playerId: input.playerId ?? "player_1",
    panel: input.panel ?? 1,
    reqId: input.reqId ?? `req-${id}`,
    stake: input.stake ?? "10.00",
    currency: "INR",
    payout: "0.00",
    isDemo: input.isDemo ?? false,
    placedAt: input.placedAt,
    status: "placed",
  });
  if (input.status && input.status !== "placed") {
    db.updateBetStatus(id, input.status, {
      payout: input.payout ?? "0.00",
      cashedMult: input.cashedMult,
      settledAt: input.placedAt ?? new Date().toISOString(),
    });
  }
  return id;
}

function signBody(body: string, timestamp = Date.now()) {
  const signature = createHmac("sha256", OPERATOR_SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return {
    "content-type": "application/json",
    "x-timestamp": String(timestamp),
    "x-signature": signature,
  };
}

test("GET /v1/me and /v1/rules expose full dynamic limits and reject bad queries", async () => {
  const api = await startApi({ houseEdge: "0.03", bettingWindowMs: 1234, crashMax: 777 });
  try {
    const me = await fetch(`${api.baseUrl}/v1/me?playerId=player_1&currency=inr`);
    assert.equal(me.status, 200);
    const meBody = (await me.json()) as any;
    assert.equal(meBody.success, true);
    assert.equal(meBody.data.playerId, "player_1");
    assert.equal(meBody.data.currency, "INR");
    assert.equal(meBody.data.balance, "1000.00");
    assert.deepEqual(meBody.data.limits, {
      minBet: "1.00",
      maxBet: "5000.00",
      maxWin: "100000.00",
      houseEdge: "0.03",
      crashMax: 777,
      bettingWindowMs: 1234,
    });
    assert.equal(typeof meBody.data.settings, "object");

    const missing = await fetch(`${api.baseUrl}/v1/me`);
    assert.equal(missing.status, 400);
    assert.equal(((await missing.json()) as any).error.code, "VALIDATION_FAILED");

    const badCurrency = await fetch(`${api.baseUrl}/v1/me?playerId=player_1&currency=!!`);
    assert.equal(badCurrency.status, 422);

    const foreignOp = await fetch(
      `${api.baseUrl}/v1/me?playerId=player_1&operatorId=other_tenant`,
    );
    assert.equal(foreignOp.status, 403);
    assert.equal(((await foreignOp.json()) as any).error.code, "FORBIDDEN");

    const rules = await fetch(`${api.baseUrl}/v1/rules`);
    assert.equal(rules.status, 200);
    const rulesBody = (await rules.json()) as any;
    assert.equal(rulesBody.data.houseEdge, "0.03");
    assert.equal(rulesBody.data.rtp, "0.97");
    assert.equal(rulesBody.data.minBet, "1.00");
    assert.equal(rulesBody.data.maxBet, "5000.00");
    assert.equal(rulesBody.data.maxWin, "100000.00");
    assert.equal(rulesBody.data.crashMax, 777);
    assert.equal(rulesBody.data.bettingWindowMs, 1234);
    assert.ok(Array.isArray(rulesBody.data.rules) && rulesBody.data.rules.length > 0);
  } finally {
    await api.close();
  }
});

test("round and bet cursor pagination is stable, complete and validates input", async () => {
  const api = await startApi();
  try {
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    // Five rounds with distinct created_at, newest first is round-5..round-1.
    for (let i = 1; i <= 5; i++) {
      const id = `round-${i}`;
      insertRound(api.db, { id, nonce: i });
      api.db.db
        .prepare("UPDATE rounds SET created_at = ?, state = 'WAITING', crash_mult = ? WHERE id = ?")
        .run(new Date(base + i * 1000).toISOString(), `${i + 1}.00`, id);
    }

    const seenRounds: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const url = new URL(`${api.baseUrl}/v1/rounds`);
      url.searchParams.set("limit", "2");
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await fetch(url);
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      seenRounds.push(...body.data.items.map((r: any) => r.roundId));
      cursor = body.data.nextCursor;
      if (!cursor) break;
    }
    assert.deepEqual(seenRounds, ["round-5", "round-4", "round-3", "round-2", "round-1"]);
    assert.equal(cursor, null);

    for (const query of ["limit=0", "limit=101", "limit=abc", "cursor=e30"]) {
      const res = await fetch(`${api.baseUrl}/v1/rounds?${query}`);
      assert.equal(res.status, 422, `${query} should be rejected`);
      assert.equal(((await res.json()) as any).error.code, "VALIDATION_FAILED");
    }
    const foreignRounds = await fetch(`${api.baseUrl}/v1/rounds?operatorId=other`);
    assert.equal(foreignRounds.status, 403);

    const oneRound = await fetch(`${api.baseUrl}/v1/rounds/round-5`);
    assert.equal(oneRound.status, 200);
    const oneRoundBody = (await oneRound.json()) as any;
    assert.equal(oneRoundBody.data.roundId, "round-5");
    assert.equal(oneRoundBody.data.state, "WAITING");
    assert.equal(oneRoundBody.data.serverSeed, "s".repeat(40));
    assert.equal(oneRoundBody.data.crashPoint, "6.00");
    assert.equal((await fetch(`${api.baseUrl}/v1/rounds/missing`)).status, 404);

    // Five bets on rounds round-1..round-5 with distinct placed_at, newest first.
    for (let i = 1; i <= 5; i++) {
      insertBet(api.db, {
        id: `bet-${i}`,
        roundId: `round-${i}`,
        reqId: `req-bet-${i}`,
        stake: `${i}0.00`,
        placedAt: new Date(base + 10_000 + i * 1000).toISOString(),
      });
    }

    const seenBets: Array<{ betId: string; stake: string; panel: number }> = [];
    cursor = null;
    for (let page = 0; page < 4; page++) {
      const url = new URL(`${api.baseUrl}/v1/bets`);
      url.searchParams.set("playerId", "player_1");
      url.searchParams.set("limit", "2");
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await fetch(url);
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      seenBets.push(...body.data.items);
      cursor = body.data.nextCursor;
      if (!cursor) break;
    }
    assert.deepEqual(
      seenBets.map((b) => b.betId),
      ["bet-5", "bet-4", "bet-3", "bet-2", "bet-1"],
    );
    assert.equal(seenBets[0].stake, "50.00");
    assert.equal(seenBets[0].panel, 1);
    assert.equal(cursor, null);

    assert.deepEqual(((await (await fetch(`${api.baseUrl}/v1/bets?playerId=player_2`)).json()) as any).data.items, []);
    assert.equal((await fetch(`${api.baseUrl}/v1/bets`)).status, 400);
    for (const query of ["playerId=player_1&limit=0", "playerId=player_1&limit=101", "playerId=player_1&cursor=e30"]) {
      const res = await fetch(`${api.baseUrl}/v1/bets?${query}`);
      assert.equal(res.status, 422, query);
    }
    const oneBet = await fetch(`${api.baseUrl}/v1/bets/bet-5`);
    assert.equal(oneBet.status, 200);
    const oneBetBody = (await oneBet.json()) as any;
    assert.equal(oneBetBody.data.betId, "bet-5");
    assert.equal(oneBetBody.data.roundId, "round-5");
    assert.equal(oneBetBody.data.stake, "50.00");
    assert.equal(oneBetBody.data.cashedAt, null);
    assert.equal((await fetch(`${api.baseUrl}/v1/bets/missing`)).status, 404);
  } finally {
    await api.close();
  }
});

test("stats/top excludes demo/losing/open bets, filters by date and validates input", async () => {
  const api = await startApi();
  try {
    const roundIds = Array.from({ length: 5 }, () => insertRound(api.db));
    insertBet(api.db, {
      id: "win-old",
      roundId: roundIds[0],
      playerId: "player_1",
      reqId: "top-1",
      stake: "100.00",
      status: "won",
      payout: "194.00",
      cashedMult: "1.94",
      placedAt: "2025-06-01T10:00:00.000Z",
      panel: 1,
    });
    insertBet(api.db, {
      id: "win-new",
      roundId: roundIds[1],
      playerId: "player_2",
      reqId: "top-2",
      stake: "100.00",
      status: "won",
      payout: "300.00",
      cashedMult: "3.00",
      placedAt: "2026-01-15T10:00:00.000Z",
      panel: 2,
    });
    insertBet(api.db, {
      id: "win-demo",
      roundId: roundIds[2],
      playerId: "player_1",
      reqId: "top-demo",
      stake: "100.00",
      status: "won",
      payout: "1000.00",
      cashedMult: "10.00",
      isDemo: true,
      placedAt: "2026-01-15T10:00:00.000Z",
      panel: 1,
    });
    insertBet(api.db, {
      id: "lost",
      roundId: roundIds[3],
      playerId: "player_1",
      reqId: "top-lost",
      stake: "100.00",
      status: "lost",
      payout: "0.00",
      placedAt: "2026-01-15T10:00:00.000Z",
      panel: 1,
    });
    insertBet(api.db, {
      id: "open",
      roundId: roundIds[4],
      playerId: "player_1",
      reqId: "top-open",
      stake: "100.00",
      status: "placed",
      placedAt: "2026-01-15T10:00:00.000Z",
      panel: 1,
    });

    const all = await fetch(`${api.baseUrl}/v1/stats/top?period=all&limit=10`);
    assert.equal(all.status, 200);
    const allBody = (await all.json()) as any;
    assert.deepEqual(
      allBody.data.items.map((i: any) => i.betId),
      ["win-new", "win-old"],
    );
    assert.equal(allBody.data.items[0].username, "p***2");
    assert.equal(allBody.data.items[0].multiplier, "3.00");
    assert.equal(allBody.data.items[0].amount, "100.00");
    assert.equal(allBody.data.items[0].payout, "300.00");
    assert.equal(allBody.data.nextCursor, null);

    const limited = await fetch(`${api.baseUrl}/v1/stats/top?period=all&limit=1`);
    const limitedBody = (await limited.json()) as any;
    assert.deepEqual(
      limitedBody.data.items.map((i: any) => i.betId),
      ["win-new"],
    );

    const dateOnly = await fetch(
      `${api.baseUrl}/v1/stats/top?since=2025-01-01&until=2025-12-31`,
    );
    assert.equal(dateOnly.status, 200);
    const dateBody = (await dateOnly.json()) as any;
    assert.deepEqual(
      dateBody.data.items.map((i: any) => i.betId),
      ["win-old"],
    );

    for (const query of [
      "period=week",
      "since=not-a-date",
      "until=2025-13-99",
      "since=2026-02-01&until=2026-01-01",
      "limit=0",
      "limit=101",
    ]) {
      const res = await fetch(`${api.baseUrl}/v1/stats/top?${query}`);
      assert.equal(res.status, 422, `${query} should be rejected`);
    }
  } finally {
    await api.close();
  }
});

test("fairness verification uses configured house edge and crash cap and validates inputs", async () => {
  const api = await startApi({ houseEdge: "0.03", crashMax: 500 });
  try {
    const verify = (body: unknown) =>
      fetch(`${api.baseUrl}/v1/fairness/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const serverSeed = "server-seed";
    const clientSeed = "client-seed";
    const ok = await verify({ serverSeed, clientSeed, nonce: 7 });
    assert.equal(ok.status, 200);
    const okBody = (await ok.json()) as any;
    assert.equal(okBody.data.seedHash, serverSeedHash(serverSeed));
    assert.equal(
      okBody.data.crashPoint,
      computeCrashPoint(serverSeed, clientSeed, 7, "0.03", 500).toFixed(2),
    );

    const defaultNonce = await verify({ serverSeed, clientSeed });
    assert.equal(
      ((await defaultNonce.json()) as any).data.crashPoint,
      computeCrashPoint(serverSeed, clientSeed, 0, "0.03", 500).toFixed(2),
    );
    const stringNonce = await verify({ serverSeed, clientSeed, nonce: "7" });
    assert.equal(((await stringNonce.json()) as any).data.crashPoint, okBody.data.crashPoint);

    // Find a seed whose uncapped crash is above 2.5x and check an explicit cap.
    let cappedSeed = "";
    for (let i = 0; i < 5000; i++) {
      const candidate = `capped-seed-${i}`;
      if (computeCrashPoint(candidate, "c", 1, "0.03", 1_000_000).gt(2.5)) {
        cappedSeed = candidate;
        break;
      }
    }
    assert.ok(cappedSeed, "expected to find a seed with a high uncapped crash point");
    const capped = await verify({ serverSeed: cappedSeed, clientSeed: "c", nonce: 1, crashMax: 1.5 });
    assert.equal(capped.status, 200);
    assert.equal(((await capped.json()) as any).data.crashPoint, "1.50");

    for (const body of [
      {},
      { serverSeed: "", clientSeed: "c" },
      { serverSeed: "s", clientSeed: "c", nonce: -1 },
      { serverSeed: "s", clientSeed: "c", nonce: 1.5 },
      { serverSeed: "s", clientSeed: "c", nonce: "abc" },
      { serverSeed: "s", clientSeed: "c", crashMax: 0 },
      { serverSeed: "s", clientSeed: "c", crashMax: "abc" },
    ]) {
      const res = await verify(body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.equal(((await res.json()) as any).error.code, "VALIDATION_FAILED");
    }
    const badJson = await fetch(`${api.baseUrl}/v1/fairness/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json",
    });
    assert.equal(badJson.status, 422);
    assert.equal(((await badJson.json()) as any).error.code, "VALIDATION_FAILED");
  } finally {
    await api.close();
  }
});

test("admin reports aggregate accurately and admin player actions enforce limits", async () => {
  const api = await startApi({ houseEdge: "0.02" });
  try {
    const roundIds = Array.from({ length: 4 }, () => insertRound(api.db));
    insertBet(api.db, {
      id: "rep-win",
      roundId: roundIds[0],
      reqId: "rep-1",
      stake: "100.00",
      status: "won",
      payout: "194.00",
      placedAt: "2025-05-01T12:00:00.000Z",
    });
    insertBet(api.db, {
      id: "rep-loss",
      roundId: roundIds[1],
      reqId: "rep-2",
      stake: "100.00",
      status: "lost",
      payout: "0.00",
      placedAt: "2025-05-02T12:00:00.000Z",
      panel: 2,
    });
    insertBet(api.db, {
      id: "rep-demo",
      roundId: roundIds[2],
      reqId: "rep-demo",
      stake: "1000.00",
      status: "won",
      payout: "2000.00",
      isDemo: true,
      placedAt: "2025-05-02T12:00:00.000Z",
    });
    insertBet(api.db, {
      id: "rep-outside",
      roundId: roundIds[3],
      reqId: "rep-outside",
      stake: "50.00",
      status: "won",
      payout: "100.00",
      placedAt: "2024-01-01T00:00:00.000Z",
    });

    const reportsUrl = `${api.baseUrl}/v1/admin/reports?from=2025-01-01&to=2025-12-31`;
    const anonymous = await fetch(reportsUrl);
    assert.equal(anonymous.status, 401);

    const res = await fetch(reportsUrl, { headers: { "x-admin-key": ADMIN_KEY } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.deepEqual(body.data, {
      from: "2025-01-01",
      to: "2025-12-31",
      bets: 2,
      turnover: "200.00",
      payout: "194.00",
      ggr: "6.00",
      observedRtp: "0.9700",
      declaredRtp: "0.9800",
    });

    for (const query of ["from=not-a-date", "to=2025-13-99", "from=2026-01-02&to=2026-01-01"]) {
      const bad = await fetch(`${api.baseUrl}/v1/admin/reports?${query}`, {
        headers: { "x-admin-key": ADMIN_KEY },
      });
      assert.equal(bad.status, 422, query);
    }

    // Blocking a player stops active auto-bet sessions immediately.
    const events: any[] = [];
    api.engine.on("auto:stopped", (frame: any) => events.push(frame));
    const sessionId = api.engine.startAutoSession({
      operatorId: "op_default",
      playerId: "player_1",
      roomId: "room1",
      panel: 1,
      stake: "5.00",
      rounds: 3,
    });
    const block = await fetch(`${api.baseUrl}/v1/admin/players/player_1/block`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": ADMIN_KEY },
      body: JSON.stringify({ reason: "regression test", selfExclusion: false }),
    });
    assert.equal(block.status, 200);
    assert.equal(((await block.json()) as any).data.status, "blocked");
    assert.equal(api.db.getAutoSession(sessionId).status, "stopped");
    assert.deepEqual(
      events.map((e) => e.reason),
      ["player_blocked"],
    );

    const unblock = await fetch(`${api.baseUrl}/v1/admin/players/player_1/unblock`, {
      method: "POST",
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(unblock.status, 200);
    assert.equal(((await unblock.json()) as any).data.status, "active");

    const limits = await fetch(`${api.baseUrl}/v1/admin/players/player_1/limits`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": ADMIN_KEY },
      body: JSON.stringify({ maxStake: "25.00", dailyLoss: "100.00", sessionMinutes: 30 }),
    });
    assert.equal(limits.status, 200);
    const limitsBody = (await limits.json()) as any;
    assert.equal(limitsBody.data.max_stake, "25.00");
    assert.equal(limitsBody.data.daily_loss, "100.00");
    assert.equal(limitsBody.data.session_minutes, 30);

    for (const payload of [
      { sessionMinutes: 0 },
      { maxStake: "-1" },
      { dailyLoss: "not-money" },
    ]) {
      const bad = await fetch(`${api.baseUrl}/v1/admin/players/player_1/limits`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-key": ADMIN_KEY },
        body: JSON.stringify(payload),
      });
      assert.equal(bad.status, 422, JSON.stringify(payload));
    }
    const missingPlayer = await fetch(`${api.baseUrl}/v1/admin/players/nobody/limits`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": ADMIN_KEY },
      body: JSON.stringify({ maxStake: "10.00" }),
    });
    assert.equal(missingPlayer.status, 404);
  } finally {
    await api.close();
  }
});

test("operator wallet API replays idempotently and records unknown rollback tombstones", async () => {
  const api = await startApi();
  try {
    const call = async (path: string, payload: Record<string, unknown>) => {
      const body = JSON.stringify(payload);
      const res = await fetch(`${api.baseUrl}/v1/operator/wallet/${path}`, {
        method: "POST",
        headers: signBody(body),
        body,
      });
      return { status: res.status, body: (await res.json()) as any };
    };

    const debit = await call("debit", {
      txId: "api-debit-1",
      playerId: "player_1",
      amount: "10.00",
      currency: "INR",
    });
    assert.equal(debit.status, 200);
    assert.equal(debit.body.balance, "990.00");
    const replay = await call("debit", {
      txId: "api-debit-1",
      playerId: "player_1",
      amount: "10.00",
      currency: "INR",
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.balance, "990.00");
    assert.equal(api.wallet.getBalance("op_default", "player_1", "INR"), "990.00");

    const conflicting = await call("debit", {
      txId: "api-debit-1",
      playerId: "player_1",
      amount: "11.00",
      currency: "INR",
    });
    assert.equal(conflicting.status, 409);
    assert.equal(conflicting.body.error.code, "DUPLICATE_REQUEST");

    const tombstone = await call("rollback", {
      txId: "api-rollback-1",
      originalTxId: "late-api-debit",
      reason: "REGRESSION_TEST",
    });
    assert.equal(tombstone.status, 200);
    assert.equal(tombstone.body.status, "OK");
    assert.equal(tombstone.body.note, "unknown original recorded");

    const late = await call("debit", {
      txId: "late-api-debit",
      playerId: "player_1",
      amount: "5.00",
      currency: "INR",
    });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, "DUPLICATE_REQUEST");
    assert.equal(api.wallet.getBalance("op_default", "player_1", "INR"), "990.00");
  } finally {
    await api.close();
  }
});

test("downloads require admin, honor explicit env paths and stream expected files", async (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "aviator-download-"));
  const distDir = join(dir, "dist");
  const apkPath = join(dir, "build.apk");
  mkdirSync(join(distDir, "assets"), { recursive: true });
  writeFileSync(join(distDir, "index.html"), "<html>regression-dist-index</html>");
  writeFileSync(join(distDir, "assets", "app.js"), "console.log('regression');");
  writeFileSync(apkPath, "FAKE-APK-CONTENT-REGRESSION");

  const savedEnv = {
    FRONTEND_DIST: process.env.FRONTEND_DIST,
    APK_PATH: process.env.APK_PATH,
    ANDROID_APK_PATH: process.env.ANDROID_APK_PATH,
  };
  const restore = () => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  t.after(() => {
    restore();
    rmSync(dir, { recursive: true, force: true });
  });

  process.env.FRONTEND_DIST = distDir;
  process.env.APK_PATH = apkPath;
  delete process.env.ANDROID_APK_PATH;

  const api = await startApi();
  try {
    assert.equal((await fetch(`${api.baseUrl}/download`)).status, 401);
    assert.equal((await fetch(`${api.baseUrl}/download/apk`)).status, 401);

    const dist = await fetch(`${api.baseUrl}/download`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(dist.status, 200);
    assert.match(
      dist.headers.get("content-disposition") ?? "",
      /aviator-crash-platform-dist\.tar\.gz/,
    );
    const archive = Buffer.from(await dist.arrayBuffer());
    assert.ok(archive.length > 0);
    const tar = gunzipSync(archive).toString("utf8");
    assert.ok(tar.includes("index.html"));
    assert.ok(tar.includes("regression-dist-index"));

    const apk = await fetch(`${api.baseUrl}/download/apk`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(apk.status, 200);
    assert.match(apk.headers.get("content-disposition") ?? "", /aviator-game\.apk/);
    assert.equal(await apk.text(), "FAKE-APK-CONTENT-REGRESSION");

    // An explicitly-configured path is authoritative: a missing path is a 404,
    // not a silent fallback to some other file on disk.
    const missingDist = join(dir, "does-not-exist");
    const missingApk = join(dir, "does-not-exist.apk");
    assert.equal(existsSync(missingDist), false);
    process.env.FRONTEND_DIST = missingDist;
    process.env.APK_PATH = missingApk;
    const noDist = await fetch(`${api.baseUrl}/download`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(noDist.status, 404);
    assert.equal(((await noDist.json()) as any).error.code, "NOT_FOUND");
    const noApk = await fetch(`${api.baseUrl}/download/apk`, {
      headers: { "x-admin-key": ADMIN_KEY },
    });
    assert.equal(noApk.status, 404);
    assert.equal(((await noApk.json()) as any).error.code, "NOT_FOUND");
  } finally {
    await api.close();
  }
});
