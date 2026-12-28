import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { DEFAULT_CONFIG, type GameConfig } from "../src/types.js";

/* Regression gates for engine defects found during the audit:
   auto-cash-out boundary, idempotent bet replay, cash-out/cancel ownership,
   operator/room isolation, auto-bet stop rules, max-win cap, chat persistence
   and wallet restart/tombstone durability. */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

interface EngineSetupOptions {
  config?: Partial<GameConfig>;
  balances?: Record<string, string>;
  players?: Array<{ id: string; operatorId?: string; currency?: string }>;
  start?: boolean;
}

function setupEngine(t: TestContext, opts: EngineSetupOptions = {}) {
  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op1", name: "Op 1", wallet_url: "internal://play" });
  const players = opts.players ?? [{ id: "p1" }];
  for (const p of players) {
    const operatorId = p.operatorId ?? "op1";
    if (operatorId !== "op1") {
      db.upsertOperator({ id: operatorId, name: operatorId, wallet_url: "internal://play" });
    }
    db.upsertPlayer({
      id: p.id,
      operator_id: operatorId,
      currency: p.currency ?? "INR",
      display_name: p.id,
    });
  }
  const balances: Record<string, string> = {};
  for (const p of players) {
    const key = `${p.operatorId ?? "op1"}:${p.id}`;
    if (!(key in balances)) balances[key] = "1000.00";
  }
  Object.assign(balances, opts.balances ?? {});
  const wallet = new WalletService(db, balances);
  const config: GameConfig = {
    ...DEFAULT_CONFIG,
    bettingWindowMs: 70,
    pauseBetweenRoundsMs: 100_000,
    tickIntervalMs: 10,
    ...opts.config,
  };
  const engine = new GameEngine(db, wallet, config);
  t.after(() => {
    engine.shutdown();
    try {
      db.close();
    } catch {
      /* already closed */
    }
  });
  const round = opts.start === false ? null : engine.startRound("op1", "room1");
  return { db, wallet, engine, round, config };
}

function room(engine: GameEngine, roomId = "room1", operatorId = "op1"): any {
  return (engine as any).getRoom(roomId, operatorId);
}

test("auto cash-out pays exactly the target when target <= crash point (tick jump)", async (t) => {
  const { engine, db } = setupEngine(t, { config: { tickIntervalMs: 100 } });
  const r = room(engine);
  r.crashPoint = "1.02";

  const bet = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "auto-win-1",
    stake: "10.00",
    currency: "INR",
    autoCashout: "1.02",
  });

  await waitFor(() => db.getBet(bet.betId)?.status === "won", 5000, "auto cash-out win");
  const stored = db.getBet(bet.betId)!;
  assert.equal(stored.status, "won");
  assert.equal(stored.cashed_mult, "1.02");
  assert.equal(stored.payout, "10.20");
  // 1000 - 10 stake + 10.20 payout.
  assert.equal(engine.getSnapshot("p1", "op1", "room1", "INR").balance.amount, "1000.20");
});

test("auto cash-out above the crash point loses the stake", async (t) => {
  const { engine, db } = setupEngine(t);
  const r = room(engine);
  r.crashPoint = "1.01";

  const bet = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "auto-lose-1",
    stake: "10.00",
    currency: "INR",
    autoCashout: "2.00",
  });

  await waitFor(() => db.getBet(bet.betId)?.status === "lost", 4000, "bet loss");
  assert.equal(db.getBet(bet.betId)!.payout, "0.00");
  assert.equal(engine.getSnapshot("p1", "op1", "room1", "INR").balance.amount, "990.00");
});

test("auto cash-out validation rejects targets at or below 1.00", (t) => {
  const { engine } = setupEngine(t);
  const r = room(engine);
  for (const bad of ["1.00", "0.50", "-2", "abc"]) {
    assert.throws(
      () =>
        engine.placeBet({
          roundId: r.currentRound,
          playerId: "p1",
          operatorId: "op1",
          roomId: "room1",
          panel: 1,
          reqId: `bad-auto-${bad}`,
          stake: "10.00",
          currency: "INR",
          autoCashout: bad,
        }),
      (err: any) => err?.error?.code === "VALIDATION_FAILED",
      `autoCashout ${bad} must be rejected`,
    );
  }
});

test("duplicate reqId replays the original bet during flight and after crash without re-debiting", async (t) => {
  const { engine, db } = setupEngine(t);
  const r = room(engine);
  r.crashPoint = "50.00";

  const accepted: any[] = [];
  engine.on("bet:accepted", (frame: any) => accepted.push(frame));

  const first = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "replay-req-1",
    stake: "10.00",
    currency: "INR",
  });
  assert.equal(first.balance, "990.00");

  await waitFor(() => r.state === "FLYING", 2000, "flight start");
  const duringFlight = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "replay-req-1",
    stake: "10.00",
    currency: "INR",
  });
  assert.equal(duringFlight.betId, first.betId);
  assert.equal(duringFlight.balance, "990.00");
  assert.equal(accepted.length, 2);
  assert.ok(accepted.every((f) => f.betId === first.betId && f.reqId === "replay-req-1"));

  // Crash the round, then replay once more: still the original result.
  r.crashPoint = "1.00";
  await waitFor(() => db.getBet(first.betId)?.status === "lost", 4000, "loss");
  await waitFor(() => r.state === "WAITING", 4000, "round waiting");
  const afterCrash = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "replay-req-1",
    stake: "10.00",
    currency: "INR",
  });
  assert.equal(afterCrash.betId, first.betId);
  assert.equal(afterCrash.balance, "990.00");
  assert.equal(accepted.length, 3);
  assert.equal(db.getBetsForRound(r.currentRound).length, 1);
  const debits = db.db
    .prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE bet_id = ? AND kind = 'debit'")
    .get(first.betId) as { n: number };
  assert.equal(debits.n, 1);
  assert.equal(engine.getSnapshot("p1", "op1", "room1", "INR").balance.amount, "990.00");
});

test("cash-out and cancel enforce ownership and leave the bet untouched on rejection", async (t) => {
  const { engine, wallet, db, config } = setupEngine(t, {
    players: [{ id: "p1" }, { id: "p2" }],
  });
  const r = room(engine);
  r.crashPoint = "100.00";

  const p1Bet = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "own-p1",
    stake: "10.00",
    currency: "INR",
  });
  engine.placeBet({
    roundId: r.currentRound,
    playerId: "p2",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "own-p2",
    stake: "10.00",
    currency: "INR",
  });

  await waitFor(() => r.state === "FLYING", 2000, "flight start");
  r.flightStart = Date.now() - 10_000;

  for (const [operatorId, playerId] of [
    ["op1", "p2"],
    ["op2", "p1"],
  ] as const) {
    assert.throws(
      () => engine.cashout({ betId: p1Bet.betId, reqId: "stolen", operatorId, playerId }),
      (err: any) => err?.error?.code === "FORBIDDEN",
    );
  }
  assert.throws(
    () => engine.cancelBet({ betId: p1Bet.betId, operatorId: "op1", playerId: "p2", currency: "INR" }),
    (err: any) => err?.error?.code === "FORBIDDEN",
  );

  // Nothing moved and the bet can still be settled by its owner.
  assert.equal(db.getBet(p1Bet.betId)?.status, "placed");
  assert.equal(wallet.getBalance("op1", "p2", "INR"), "990.00");
  const paid = engine.cashout({
    betId: p1Bet.betId,
    reqId: "mine",
    operatorId: "op1",
    playerId: "p1",
  });
  assert.ok(Number(paid.mult) > 1);
  assert.equal(db.getBet(p1Bet.betId)?.status, "won");
  assert.ok(Number(paid.payout) > 10);
  assert.equal(engine.getConfig().maxWin, config.maxWin);
});

test("betting is rejected in another operator's round or another room", (t) => {
  const { engine } = setupEngine(t, {
    players: [
      { id: "p1" },
      { id: "px", operatorId: "op2" },
    ],
  });
  const op2Round = engine.startRound("op2", "room1");
  const op1Room2Round = engine.startRound("op1", "room2");

  assert.throws(
    () =>
      engine.placeBet({
        roundId: op2Round.id,
        playerId: "p1",
        operatorId: "op1",
        roomId: "room1",
        panel: 1,
        reqId: "cross-op-req",
        stake: "5.00",
        currency: "INR",
      }),
    (err: any) => err?.error?.code === "FORBIDDEN",
  );
  assert.throws(
    () =>
      engine.placeBet({
        roundId: op1Room2Round.id,
        playerId: "p1",
        operatorId: "op1",
        roomId: "room1",
        panel: 1,
        reqId: "cross-room-req",
        stake: "5.00",
        currency: "INR",
      }),
    (err: any) => err?.error?.code === "FORBIDDEN",
  );
  // Starting a second round in a non-idle room is refused.
  assert.throws(
    () => engine.startRound("op1", "room1"),
    (err: any) => err?.status === 409,
  );
});

test("auto-bet session places one bet per round and finishes after its round count", async (t) => {
  const { engine, db } = setupEngine(t, { start: false });

  const events: any[] = [];
  engine.on("auto:stopped", (frame: any) => events.push(frame));

  const sessionId = engine.startAutoSession({
    operatorId: "op1",
    playerId: "p1",
    roomId: "room1",
    panel: 1,
    stake: "10.00",
    rounds: 2,
    stopRules: { balanceBelow: "1.00" },
  });

  const r1 = engine.startRound("op1", "room1");
  const req1 = `auto_${sessionId}_${r1.id}`;
  const autoBet1 = db.getBetByReq("op1", "p1", req1);
  assert.ok(autoBet1, "first auto bet was placed");
  assert.equal(autoBet1!.stake, "10.00");
  assert.equal(engine.getSnapshot("p1", "op1", "room1", "INR").balance.amount, "990.00");
  room(engine).crashPoint = "1.00";
  await waitFor(() => db.getBet(autoBet1!.id)?.status === "lost", 4000, "round 1 loss");
  await waitFor(() => room(engine).state === "WAITING", 4000, "round 1 waiting");

  let session = db.getAutoSession(sessionId);
  assert.equal(session.status, "active");
  assert.equal(session.rounds_left, 1);
  assert.equal(events.length, 0);

  const r2 = engine.startRound("op1", "room1");
  const req2 = `auto_${sessionId}_${r2.id}`;
  const autoBet2 = db.getBetByReq("op1", "p1", req2);
  assert.ok(autoBet2, "second auto bet was placed");
  room(engine).crashPoint = "1.00";
  await waitFor(() => db.getBet(autoBet2!.id)?.status === "lost", 4000, "round 2 loss");
  await waitFor(() => db.getAutoSession(sessionId).status === "finished", 4000, "session finished");

  session = db.getAutoSession(sessionId);
  assert.equal(session.rounds_left, 0);
  assert.deepEqual(
    events.map((e) => ({ panel: e.panel, reason: e.reason })),
    [{ panel: 1, reason: "rounds_complete" }],
  );
  assert.equal(engine.getSnapshot("p1", "op1", "room1", "INR").balance.amount, "980.00");

  // A finished session must not place more bets on the next round.
  const r3 = engine.startRound("op1", "room1");
  assert.equal(db.getBetByReq("op1", "p1", `auto_${sessionId}_${r3.id}`), null);
  assert.equal(db.getActiveAutoSessions().length, 0);
});

test("auto-bet stop rules: balanceBelow, lossLimit, singleWinAbove/winAbove, sanitized _loss", async (t) => {
  // --- Validation + sanitisation ---
  {
    const { engine, db } = setupEngine(t, { start: false });
    assert.throws(
      () =>
        engine.startAutoSession({
          operatorId: "op1",
          playerId: "p1",
          panel: 1,
          stake: "10.00",
          rounds: 0,
        }),
      (err: any) => err?.error?.code === "VALIDATION_FAILED",
    );
    assert.throws(
      () =>
        engine.startAutoSession({
          operatorId: "op1",
          playerId: "p1",
          panel: 1,
          stake: "10.00",
          rounds: 1,
          stopRules: { lossLimit: "not-money" },
        }),
      (err: any) => err?.error?.code === "VALIDATION_FAILED",
    );
    const id = engine.startAutoSession({
      operatorId: "op1",
      playerId: "p1",
      roomId: "room1",
      panel: 1,
      stake: "10.00",
      rounds: 2,
      stopRules: { lossLimit: 15, _loss: "999.00" },
    });
    const stored = JSON.parse(db.getAutoSession(id).stop_rules);
    assert.equal(stored.lossLimit, "15");
    assert.equal(stored._loss, undefined);
    // Starting a second session on the same panel is rejected.
    assert.throws(
      () =>
        engine.startAutoSession({
          operatorId: "op1",
          playerId: "p1",
          roomId: "room1",
          panel: 1,
          stake: "10.00",
          rounds: 1,
        }),
      (err: any) => err?.error?.code === "DUPLICATE_REQUEST",
    );
  }

  // --- balanceBelow stops before any bet ---
  {
    const { engine, db } = setupEngine(t, {
      start: false,
      balances: { "op1:p1": "50.00" },
    });
    const events: any[] = [];
    engine.on("auto:stopped", (frame: any) => events.push(frame));
    const id = engine.startAutoSession({
      operatorId: "op1",
      playerId: "p1",
      roomId: "room1",
      panel: 1,
      stake: "10.00",
      rounds: 2,
      stopRules: { balanceBelow: "100.00" },
    });
    const r = engine.startRound("op1", "room1");
    assert.equal(db.getAutoSession(id).status, "finished");
    assert.equal(db.getBetByReq("op1", "p1", `auto_${id}_${r.id}`), null);
    assert.deepEqual(
      events.map((e) => e.reason),
      ["balance_below"],
    );
    assert.equal(db.getWalletBalance("op1", "p1", "INR"), "50.00");
  }

  // --- lossLimit accumulates across lost rounds and stops ---
  {
    const { engine, db } = setupEngine(t, { start: false });
    const events: any[] = [];
    engine.on("auto:stopped", (frame: any) => events.push(frame));
    const id = engine.startAutoSession({
      operatorId: "op1",
      playerId: "p1",
      roomId: "room1",
      panel: 1,
      stake: "10.00",
      rounds: 5,
      stopRules: { lossLimit: "15.00" },
    });

    const r1 = engine.startRound("op1", "room1");
    const bet1 = db.getBetByReq("op1", "p1", `auto_${id}_${r1.id}`)!;
    room(engine).crashPoint = "1.00";
    await waitFor(() => db.getBet(bet1.id)?.status === "lost", 4000, "round 1 loss");
    await waitFor(() => room(engine).state === "WAITING", 4000, "round 1 waiting");
    assert.equal(db.getAutoSession(id).status, "active");
    assert.equal(JSON.parse(db.getAutoSession(id).stop_rules)._loss, "10.00");

    const r2 = engine.startRound("op1", "room1");
    const bet2 = db.getBetByReq("op1", "p1", `auto_${id}_${r2.id}`)!;
    room(engine).crashPoint = "1.00";
    await waitFor(() => db.getBet(bet2.id)?.status === "lost", 4000, "round 2 loss");
    await waitFor(() => db.getAutoSession(id).status === "finished", 4000, "loss limit stop");
    assert.deepEqual(
      events.map((e) => e.reason),
      ["loss_limit"],
    );

    const r3 = engine.startRound("op1", "room1");
    assert.equal(db.getBetByReq("op1", "p1", `auto_${id}_${r3.id}`), null);
  }

  // --- singleWinAbove and its winAbove alias stop after a winning payout ---
  {
    const { engine, db } = setupEngine(t, { start: false });
    const events: any[] = [];
    engine.on("auto:stopped", (frame: any) => events.push(frame));
    const id1 = engine.startAutoSession({
      operatorId: "op1",
      playerId: "p1",
      roomId: "room1",
      panel: 1,
      stake: "10.00",
      autoCashout: "1.02",
      rounds: 5,
      stopRules: { singleWinAbove: "10.15" },
    });
    const id2 = engine.startAutoSession({
      operatorId: "op1",
      playerId: "p1",
      roomId: "room1",
      panel: 2,
      stake: "10.00",
      autoCashout: "1.02",
      rounds: 5,
      stopRules: { winAbove: "10.15" },
    });
    const r = engine.startRound("op1", "room1");
    room(engine).crashPoint = "1.10";
    // Run long enough for both auto cash-outs at 1.02x (~330ms of flight).
    await waitFor(
      () =>
        db.getAutoSession(id1).status === "finished" &&
        db.getAutoSession(id2).status === "finished",
      5000,
      "single-win stops",
    );
    assert.deepEqual(
      events.map((e) => `${e.panel}:${e.reason}`).sort(),
      ["1:single_win", "2:single_win"],
    );
    const b1 = db.getBetByReq("op1", "p1", `auto_${id1}_${r.id}`)!;
    const b2 = db.getBetByReq("op1", "p1", `auto_${id2}_${r.id}`)!;
    assert.equal(b1.status, "won");
    assert.equal(b1.payout, "10.20");
    assert.equal(b2.status, "won");
    assert.equal(b2.payout, "10.20");
  }
});

test("blocked player stops an active auto-bet session at the next round", (t) => {
  const { engine, db } = setupEngine(t, { start: false });
  const events: any[] = [];
  engine.on("auto:stopped", (frame: any) => events.push(frame));
  const id = engine.startAutoSession({
    operatorId: "op1",
    playerId: "p1",
    roomId: "room1",
    panel: 1,
    stake: "10.00",
    rounds: 3,
  });

  // Direct block: engine helper used by the admin API / socket cleanup.
  db.setPlayerStatus("op1", "p1", "blocked");
  engine.stopAutoSessionsForPlayer("op1", "p1", "player_blocked");
  assert.equal(db.getAutoSession(id).status, "stopped");
  assert.deepEqual(
    events.map((e) => e.reason),
    ["player_blocked"],
  );

  // A session activated while the player is blocked is terminated on round start.
  db.setPlayerStatus("op1", "p1", "active");
  const id2 = engine.startAutoSession({
    operatorId: "op1",
    playerId: "p1",
    roomId: "room1",
    panel: 2,
    stake: "10.00",
    rounds: 3,
  });
  db.setPlayerStatus("op1", "p1", "blocked");
  const r = engine.startRound("op1", "room1");
  assert.equal(db.getAutoSession(id2).status, "stopped");
  assert.equal(db.getBetByReq("op1", "p1", `auto_${id2}_${r.id}`), null);
  assert.equal(events[events.length - 1].reason, "player_blocked");
});

test("payout is capped at maxWin while recording the actual cash-out multiplier", async (t) => {
  const { engine, db, wallet } = setupEngine(t, {
    config: { maxWin: "25.00" },
  });
  const r = room(engine);
  r.crashPoint = "100.00";
  const bet = engine.placeBet({
    roundId: r.currentRound,
    playerId: "p1",
    operatorId: "op1",
    roomId: "room1",
    panel: 1,
    reqId: "cap-1",
    stake: "10.00",
    currency: "INR",
  });

  await waitFor(() => r.state === "FLYING", 2000, "flight start");
  r.flightStart = Date.now() - 20_000; // multiplier ~3.32x => raw payout ~33.20
  const result = engine.cashout({
    betId: bet.betId,
    reqId: "cap-cashout",
    operatorId: "op1",
    playerId: "p1",
  });
  assert.ok(Number(result.mult) >= 3, `expected ~3.3x, got ${result.mult}`);
  assert.equal(result.payout, "25.00");
  assert.equal(result.balance, "1015.00");
  const stored = db.getBet(bet.betId)!;
  assert.equal(stored.status, "won");
  assert.equal(stored.payout, "25.00");
  assert.equal(stored.cashed_mult, result.mult);
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1015.00");
});

test("chat messages persist, are room/operator scoped and reuse the masked username", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aviator-chat-"));
  const dbPath = join(dir, "chat.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let db = new CrashDatabase(dbPath);
  db.upsertOperator({ id: "op1", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "alice", operator_id: "op1", currency: "INR", display_name: "alice" });
  db.upsertPlayer({ id: "bob", operator_id: "op1", currency: "INR", display_name: "bob" });
  let wallet = new WalletService(db, {});
  let engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });

  const frame = engine.addChatMessage({
    operatorId: "op1",
    playerId: "alice",
    roomId: "room1",
    text: "hello table",
  });
  assert.equal(frame.t, "chat_msg");
  assert.equal(frame.user, "a***e");
  assert.equal(frame.text, "hello table");
  engine.addChatMessage({ operatorId: "op1", playerId: "bob", roomId: "room2", text: "other room" });

  const snapRoom1 = engine.getSnapshot("bob", "op1", "room1", "INR");
  assert.equal(snapRoom1.chat.length, 1);
  assert.deepEqual(
    snapRoom1.chat.map((m: any) => ({ user: m.user, text: m.text })),
    [{ user: "a***e", text: "hello table" }],
  );
  const snapRoom2 = engine.getSnapshot("bob", "op1", "room2", "INR");
  assert.equal(snapRoom2.chat.length, 1);
  assert.equal(snapRoom2.chat[0].text, "other room");
  assert.equal(db.getChatMessages("room1", 50, "op2").length, 0);

  engine.shutdown();
  db.close();

  // Persistence across a process restart.
  db = new CrashDatabase(dbPath);
  wallet = new WalletService(db, {});
  engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  t.after(() => {
    engine.shutdown();
    try {
      db.close();
    } catch {
      /* closed */
    }
  });
  const rows = db.getChatMessages("room1", 50, "op1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].body, "hello table");
  const persisted = engine.getSnapshot("bob", "op1", "room1", "INR");
  assert.equal(persisted.chat.length, 1);
  assert.equal(persisted.chat[0].text, "hello table");
});

test("wallet balances, idempotency and rollback tombstones survive restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aviator-wallet-"));
  const dbPath = join(dir, "wallet.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let db = new CrashDatabase(dbPath);
  t.after(() => {
    try {
      db.close();
    } catch {
      /* closed */
    }
  });
  let wallet = new WalletService(db, { "op1:p1": "1000.00" });

  const debit = wallet.debit({
    txId: "tx-d1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
  });
  assert.equal(debit.balance, "900.00");
  const credit = wallet.credit({
    txId: "tx-c1",
    operatorId: "op1",
    playerId: "p1",
    amount: "25.00",
    currency: "INR",
  });
  assert.equal(credit.balance, "925.00");
  const rollback = wallet.rollback({
    txId: "tx-r1",
    originalTxId: "tx-d1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
    reason: "BET_CANCELLED",
  });
  assert.equal(rollback.balance, "1025.00");

  // Unknown-original rollback records a tombstone without moving money.
  const tomb = wallet.rollback({
    txId: "tx-tomb",
    originalTxId: "late-debit",
    operatorId: "op1",
    playerId: "p1",
    amount: "50.00",
    currency: "INR",
    reason: "ROUND_VOIDED",
  });
  assert.equal(tomb.balance, "1025.00");
  assert.throws(
    () =>
      wallet.debit({
        txId: "late-debit",
        operatorId: "op1",
        playerId: "p1",
        amount: "50.00",
        currency: "INR",
      }),
    (err: any) => err?.error?.code === "DUPLICATE_REQUEST",
  );
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1025.00");

  db.close();

  db = new CrashDatabase(dbPath);
  wallet = new WalletService(db, { "op1:p1": "1000.00" });
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1025.00");

  // Replays return the original recorded result and never move money again.
  const replayDebit = wallet.debit({
    txId: "tx-d1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
  });
  assert.equal(replayDebit.balance, "900.00");
  const replayCredit = wallet.credit({
    txId: "tx-c1",
    operatorId: "op1",
    playerId: "p1",
    amount: "25.00",
    currency: "INR",
  });
  assert.equal(replayCredit.balance, "925.00");
  const replayRollback = wallet.rollback({
    txId: "tx-r1",
    originalTxId: "tx-d1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
    reason: "BET_CANCELLED",
  });
  assert.equal(replayRollback.balance, "1025.00");

  // A fresh rollback txId for the same original debit is a no-op.
  const secondRefund = wallet.rollback({
    txId: "tx-r1b",
    originalTxId: "tx-d1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
    reason: "BET_CANCELLED",
  });
  assert.equal(secondRefund.balance, "1025.00");
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1025.00");

  // The tombstone still blocks the late debit after restart.
  assert.throws(
    () =>
      wallet.debit({
        txId: "late-debit",
        operatorId: "op1",
        playerId: "p1",
        amount: "50.00",
        currency: "INR",
      }),
    (err: any) =>
      err?.error?.code === "INSUFFICIENT_FUNDS" || err?.error?.code === "DUPLICATE_REQUEST",
  );
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1025.00");

  // Reusing a txId with different parameters is rejected.
  assert.throws(
    () =>
      wallet.debit({
        txId: "tx-d1",
        operatorId: "op1",
        playerId: "p1",
        amount: "1.00",
        currency: "INR",
      }),
    (err: any) => err?.error?.code === "DUPLICATE_REQUEST",
  );
});
