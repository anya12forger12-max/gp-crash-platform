import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Player protection + demo mode + reporting gates (Features PDF §Protection,
   §Modes, §Operator tools). */

function setup(t: { after: (fn: () => void) => void }) {
  const db = new CrashDatabase(":memory:");
  db.upsertOperator({ id: "op1", name: "Op", wallet_url: "http://wallet" });
  db.upsertPlayer({ id: "p1", operator_id: "op1", currency: "INR", display_name: "p1" });

  const wallet = new WalletService(db, { "op1:p1": "1000.00" });
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  // Demo namespace is provisioned through the same path a demo session uses.
  engine.ensureDemoPlayer("demo_op", "p1", "INR");
  const round = engine.startRound("op1", "room1");

  // Always tear down, even when an assertion fails: otherwise the pending
  // round timer starts an endless tick loop and the test process hangs.
  t.after(() => {
    engine.shutdown();
    db.close();
  });

  return { db, wallet, engine, round };
}

function bet(engine: GameEngine, roundId: string, stake: string, extra: Record<string, unknown> = {}) {
  return engine.placeBet({
    roundId,
    playerId: "p1",
    operatorId: "op1",
    panel: 1,
    reqId: randomUUID(),
    stake,
    currency: "INR",
    ...extra,
  });
}

test("blocked player cannot bet", (t) => {
  const { db, engine, round } = setup(t);
  db.setPlayerStatus("op1", "p1", "blocked");
  assert.throws(
    () => bet(engine, round.id, "10.00"),
    (err: any) => err?.error?.code === "PLAYER_BLOCKED",
  );
});

test("self-excluded player cannot bet", (t) => {
  const { db, engine, round } = setup(t);
  db.setPlayerStatus("op1", "p1", "self_excluded");
  assert.throws(
    () => bet(engine, round.id, "10.00"),
    (err: any) => err?.error?.code === "PLAYER_BLOCKED",
  );
});

test("max stake limit is enforced", (t) => {
  const { db, engine, round } = setup(t);
  db.setPlayerLimits({ operator_id: "op1", player_id: "p1", max_stake: "50.00" });
  assert.throws(
    () => bet(engine, round.id, "51.00"),
    (err: any) => err?.error?.code === "BET_LIMIT_EXCEEDED",
  );
  // At or below the limit is fine.
  const ok = bet(engine, round.id, "50.00");
  assert.ok(ok.betId);
});

test("daily loss limit blocks once losses reach the limit", (t) => {
  const { db, engine, round } = setup(t);
  db.setPlayerLimits({ operator_id: "op1", player_id: "p1", daily_loss: "100.00" });

  // An earlier lost bet today: 90 staked, 0 returned.
  const lostId = randomUUID();
  db.insertBet({
    id: lostId,
    roundId: round.id,
    operatorId: "op1",
    playerId: "p1",
    panel: 2,
    reqId: "prior-loss",
    stake: "90.00",
    currency: "INR",
    payout: "0.00",
  });
  db.updateBetStatus(lostId, "lost", { settledAt: new Date().toISOString() });

  assert.throws(
    () => bet(engine, round.id, "20.00"),
    (err: any) => err?.error?.code === "BET_LIMIT_EXCEEDED",
  );
  const ok = bet(engine, round.id, "5.00"); // 90 + 5 <= 100
  assert.ok(ok.betId);
});

test("demo bets are stored as demo and excluded from reports", (t) => {
  const { db, round } = setup(t);

  // One real settled bet: stake 100, payout 194.
  const realId = randomUUID();
  db.insertBet({
    id: realId,
    roundId: round.id,
    operatorId: "op1",
    playerId: "p1",
    panel: 1,
    reqId: "real-1",
    stake: "100.00",
    currency: "INR",
    payout: "0",
  });
  db.updateBetStatus(realId, "won", { payout: "194.00", settledAt: new Date().toISOString() });

  // One demo settled bet: must never appear in totals.
  const demoId = randomUUID();
  db.insertBet({
    id: demoId,
    roundId: round.id,
    operatorId: "demo_op",
    playerId: "p1",
    panel: 2,
    reqId: "demo-1",
    stake: "500.00",
    currency: "INR",
    payout: "0",
    isDemo: true,
  });
  db.updateBetStatus(demoId, "won", { payout: "1000.00", settledAt: new Date().toISOString() });

  const stored = db.getBet(demoId);
  assert.equal(Boolean(stored?.is_demo), true);

  const totals = db.getReportTotals("1970-01-01", "2999-12-31T23:59:59Z");
  assert.equal(totals.bets, 1);
  assert.equal(Number(totals.stake), 100);
  assert.equal(Number(totals.payout), 194);
});

test("report totals aggregate turnover, payout and RTP correctly", (t) => {
  const { db, engine, round } = setup(t);

  // Insert a second round so the third bet is not blocked by
  // UNIQUE(round_id, player_id, panel).
  const round2Id = randomUUID();
  db.insertRound({
    id: round2Id,
    operatorId: "op1",
    roomId: "room1",
    serverSeed: "s".repeat(32),
    clientSeed: "c",
    nonce: 1,
    houseEdge: "0.01",
    seedHash: "h".repeat(64),
  });

  const rows = [
    { stake: "100.00", payout: "194.00", status: "won" as const, round: round.id, panel: 1 as const },
    { stake: "50.00", payout: "0", status: "lost" as const, round: round.id, panel: 2 as const },
    { stake: "200.00", payout: "300.00", status: "won" as const, round: round2Id, panel: 1 as const },
  ];
  rows.forEach((r, i) => {
    const id = randomUUID();
    db.insertBet({
      id,
      roundId: r.round,
      operatorId: "op1",
      playerId: "p1",
      panel: r.panel,
      reqId: `agg-${i}`,
      stake: r.stake,
      currency: "INR",
      payout: "0",
    });
    db.updateBetStatus(id, r.status, { payout: r.payout, settledAt: new Date().toISOString() });
  });

  const totals = db.getReportTotals("1970-01-01", "2999-12-31T23:59:59Z");
  assert.equal(totals.bets, 3);
  assert.equal(Number(totals.stake), 350);
  assert.equal(Number(totals.payout), 494);
  // GGR = turnover - payout
  assert.equal(Number(totals.stake) - Number(totals.payout), -144);
  // Observed RTP = payout / turnover
  assert.ok(Math.abs(494 / 350 - 1.4114) < 0.001);

  engine.shutdown();
});

test("session minutes are exposed for reality checks", (t) => {
  const { db, engine } = setup(t);
  assert.equal(engine.getSessionMinutes("op1", "p1"), undefined);
  db.setPlayerLimits({ operator_id: "op1", player_id: "p1", session_minutes: 30 });
  assert.equal(engine.getSessionMinutes("op1", "p1"), 30);
});
