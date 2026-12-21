import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Decimal from "decimal.js";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { DEFAULT_CONFIG } from "../src/types.js";

/* Data-structure and commit-boundary gates: schema integrity, foreign keys,
   ledger/balance reconciliation and crash-window recovery. */

function tempDb(t: { after: (fn: () => unknown) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "aviator-data-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "data.db");
}

function assertDatabaseConsistent(db: CrashDatabase) {
  const integrity = db.db.pragma("integrity_check") as any[];
  assert.equal(integrity[0].integrity_check, "ok");
  const fk = db.db.pragma("foreign_key_check") as any[];
  assert.deepEqual(fk, []);
  const quick = db.db.pragma("quick_check") as any[];
  assert.equal(quick[0].quick_check, "ok");
}

/** Recompute a player's balance from the opening balance + append-only ledger. */
function ledgerBalance(
  db: CrashDatabase,
  operatorId: string,
  playerId: string,
  currency: string,
  opening = "0",
): string {
  const rows = db.db
    .prepare(
      "SELECT kind, amount FROM ledger_entries WHERE operator_id = ? AND player_id = ? AND currency = ? AND status = 'confirmed'",
    )
    .all(operatorId, playerId, currency) as Array<{ kind: string; amount: string }>;
  let total = new Decimal(opening);
  for (const row of rows) {
    if (row.kind === "debit") total = total.minus(new Decimal(row.amount));
    else total = total.plus(new Decimal(row.amount));
  }
  return total.toFixed(2);
}

test("recovery never double-pays a win whose credit already landed", (t) => {
  const path = tempDb(t);
  const config = { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 };
  const db = new CrashDatabase(path);
  t.after(() => db.close());
  db.upsertOperator({ id: "op1", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "p1", operator_id: "op1", currency: "INR", display_name: "p1" });
  const wallet = new WalletService(db, { "op1:p1": "1000.00" });

  const engine = new GameEngine(db, wallet, config);
  const round = engine.startRound("op1", "room1");
  const { betId } = engine.placeBet({
    roundId: round.id,
    playerId: "p1",
    operatorId: "op1",
    panel: 1,
    reqId: "crash-window-1",
    stake: "100.00",
    currency: "INR",
  });
  assert.equal(wallet.getBalance("op1" as any, "p1" as any, "INR"), "900.00");

  // Simulate a crash between the payout and the bet-status update: the
  // credit is committed but the bet still looks open.
  wallet.credit({
    txId: `credit:${betId}`,
    betId,
    operatorId: "op1",
    playerId: "p1",
    amount: "200.00",
    currency: "INR",
  });
  engine.shutdown();

  // A restart runs recovery. It must accept the win, not refund the stake.
  const engine2 = new GameEngine(db, wallet, config);
  t.after(() => engine2.shutdown());

  assert.equal(wallet.getBalance("op1" as any, "p1" as any, "INR"), "1100.00");
  const bet = db.getBet(betId);
  assert.equal(bet?.status, "won");
  assert.equal(bet?.payout, "200.00");
  assert.equal(db.getRollbackForOriginal(`debit:${betId}`), undefined);
  assert.equal(db.getRound(round.id)?.state, "WAITING");
  assertDatabaseConsistent(db);
});

test("a full lifecycle reconciles and survives a reopen", (t) => {
  const path = tempDb(t);
  let db = new CrashDatabase(path);

  db.upsertOperator({ id: "op1", name: "Op", wallet_url: "internal://play" });
  db.upsertPlayer({ id: "p1", operator_id: "op1", currency: "INR", display_name: "p1" });
  db.insertRound({
    id: "round-1",
    operatorId: "op1",
    roomId: "room1",
    serverSeed: "s".repeat(32),
    clientSeed: "c",
    nonce: 1,
    houseEdge: "0.01",
    seedHash: "h".repeat(64),
  });

  const wallet = new WalletService(db, { "op1:p1": "500.00" });
  for (const [betId, reqId] of [["b1", "req-1"], ["b2", "req-2"]] as const) {
    db.insertBet({
      id: betId,
      roundId: "round-1",
      operatorId: "op1",
      playerId: "p1",
      panel: betId === "b1" ? 1 : 2,
      reqId,
      stake: "100.00",
      currency: "INR",
      payout: "0.00",
      status: "placed",
    });
  }
  wallet.debit({
    txId: "debit:b1",
    betId: "b1",
    operatorId: "op1",
    playerId: "p1",
    amount: "100.00",
    currency: "INR",
    roundId: "round-1",
  });
  wallet.credit({ txId: "credit:b1", betId: "b1", operatorId: "op1", playerId: "p1", amount: "250.00", currency: "INR" });
  wallet.debit({ txId: "debit:b2", betId: "b2", operatorId: "op1", playerId: "p1", amount: "50.00", currency: "INR" });
  wallet.rollback({
    txId: "rollback:b2",
    originalTxId: "debit:b2",
    operatorId: "op1",
    playerId: "p1",
    amount: "50.00",
    currency: "INR",
    reason: "test",
  });

  // Populate the auxiliary tables introduced by the notification work.
  for (let i = 0; i < 10; i++) {
    db.insertNotification({
      id: `n-${i}`,
      operatorId: "op1",
      playerId: "p1",
      type: "win",
      title: `t${i}`,
      body: "b",
      data: JSON.stringify({ i }),
    });
  }
  db.upsertPushSubscription({
    id: "s1",
    operatorId: "op1" as any,
    playerId: "p1" as any,
    endpoint: "https://push.example/e",
    p256dh: "k",
    auth: "a",
  });
  db.upsertDeviceToken({ id: "d1", operatorId: "op1" as any, playerId: "p1" as any, token: "tok" });
  db.insertAdminAlert({ id: "a1", type: "big_win", message: "big", severity: "info" });
  db.insertChatMessage({ id: "c1", room_id: "room1", operator_id: "op1", player_id: "p1", body: "hi" });
  db.insertAudit({ id: "au1", actor_type: "player", action: "test" });

  assertDatabaseConsistent(db);
  assert.equal(wallet.getBalance("op1" as any, "p1" as any, "INR"), "650.00");
  assert.equal(ledgerBalance(db, "op1", "p1", "INR", "500.00"), "650.00");
  assert.equal(db.getPendingLedger().length, 0);

  // Everything is committed to disk: a reopen sees the same data.
  db.close();
  db = new CrashDatabase(path);
  t.after(() => db.close());
  assertDatabaseConsistent(db);
  assert.equal((db.db.pragma("journal_mode", { simple: true }) as string).toLowerCase(), "wal");
  assert.equal(new WalletService(db).getBalance("op1" as any, "p1" as any, "INR"), "650.00");
  assert.equal(db.listNotifications("op1" as any, "p1" as any).length, 10);
  assert.equal(db.listPushSubscriptions("op1" as any, "p1" as any).length, 1);
  assert.equal(db.listDeviceTokens("op1" as any, "p1" as any).length, 1);
  assert.equal(db.listAdminAlerts().length, 1);
});
