import { test } from "node:test";
import assert from "node:assert/strict";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";

/* Wallet contract gate: duplicate, delayed and out-of-order calls never
   change totals twice. */

function freshWallet(initial = "1000.00") {
  const db = new CrashDatabase(":memory:");
  const wallet = new WalletService(db, { "op1:p1": initial });
  return { db, wallet };
}

test("idempotent debit: same txId applies once", () => {
  const { wallet, db } = freshWallet();
  const first = wallet.debit({ txId: "tx-1", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR" });
  const second = wallet.debit({ txId: "tx-1", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR" });
  assert.equal(first.balance, "900.00");
  assert.equal(second.balance, "900.00");
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "900.00");
  db.close();
});

test("idempotent credit: same txId applies once", () => {
  const { wallet, db } = freshWallet();
  wallet.credit({ txId: "tx-c", operatorId: "op1", playerId: "p1", amount: "250.00", currency: "INR" });
  wallet.credit({ txId: "tx-c", operatorId: "op1", playerId: "p1", amount: "250.00", currency: "INR" });
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1250.00");
  db.close();
});

test("insufficient funds is rejected and no money moves", () => {
  const { wallet, db } = freshWallet("50.00");
  assert.throws(
    () => wallet.debit({ txId: "tx-big", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR" }),
    (err: any) => err?.error?.code === "INSUFFICIENT_FUNDS",
  );
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "50.00");
  db.close();
});

test("rollback refunds a confirmed debit exactly once", () => {
  const { wallet, db } = freshWallet();
  wallet.debit({ txId: "tx-d", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR" });
  wallet.rollback({ txId: "tx-r", originalTxId: "tx-d", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR", reason: "ROUND_VOIDED" });
  wallet.rollback({ txId: "tx-r", originalTxId: "tx-d", operatorId: "op1", playerId: "p1", amount: "100.00", currency: "INR", reason: "ROUND_VOIDED" });
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "1000.00");
  db.close();
});

test("debit then credit keeps an exact decimal ledger (no float drift)", () => {
  const { wallet, db } = freshWallet("100.10");
  wallet.debit({ txId: "a", operatorId: "op1", playerId: "p1", amount: "0.10", currency: "INR" });
  wallet.credit({ txId: "b", operatorId: "op1", playerId: "p1", amount: "0.20", currency: "INR" });
  assert.equal(wallet.getBalance("op1", "p1", "INR"), "100.20");
  db.close();
});

test("ledger records every movement and never deletes rows", () => {
  const { wallet, db } = freshWallet();
  wallet.debit({ txId: "l1", operatorId: "op1", playerId: "p1", amount: "10.00", currency: "INR" });
  wallet.credit({ txId: "l2", operatorId: "op1", playerId: "p1", amount: "20.00", currency: "INR" });
  const rows = db.db.prepare("SELECT kind, status FROM ledger_entries ORDER BY created_at").all();
  assert.deepEqual(rows, [
    { kind: "debit", status: "confirmed" },
    { kind: "credit", status: "confirmed" },
  ]);
  db.close();
});
