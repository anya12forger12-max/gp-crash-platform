import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CrashDatabase } from "../src/db.js";

/* Migration gate: the legacy UNIQUE(round_id, player_id, panel) constraint on
   bets made it impossible to replace a voided bet in the same round. The
   constructor must rebuild the table, keep every row, and install the partial
   unique index that only covers live/settled bets. */

test("legacy bets table is rebuilt with a partial unique index", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aviator-migration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "legacy.db");

  // Fabricate a database with the old bets schema and one historical row.
  const raw = new Database(path);
  raw.exec(`
    CREATE TABLE bets (
      id            TEXT PRIMARY KEY,
      round_id      TEXT NOT NULL,
      operator_id   TEXT NOT NULL,
      player_id     TEXT NOT NULL,
      panel         INT NOT NULL CHECK (panel IN (1, 2)),
      req_id        TEXT NOT NULL,
      stake         TEXT NOT NULL CHECK (stake > 0),
      currency      CHAR(3) NOT NULL,
      auto_cashout  TEXT,
      cashed_mult   TEXT,
      payout        TEXT NOT NULL DEFAULT '0',
      status        TEXT NOT NULL,
      is_demo       INT NOT NULL DEFAULT 0,
      placed_at     TEXT NOT NULL DEFAULT (datetime('now')),
      settled_at    TEXT,
      UNIQUE (round_id, player_id, panel)
    );
    INSERT INTO bets (id, round_id, operator_id, player_id, panel, req_id, stake, currency, payout, status)
    VALUES ('legacy-1', 'round-1', 'op1', 'p1', 1, 'req-1', '10.00', 'INR', '0', 'void');
  `);
  raw.close();

  const db = new CrashDatabase(path);
  t.after(() => db.close());

  const rebuiltSql = (
    db.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bets'").get() as any
  ).sql as string;
  assert.doesNotMatch(rebuiltSql, /UNIQUE\s*\(\s*round_id\s*,\s*player_id\s*,\s*panel\s*\)/i);
  assert.ok(
    db.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_bets_active_panel'").get(),
    "partial unique index should exist",
  );

  // The historical row survived untouched.
  const kept = db.db.prepare("SELECT * FROM bets WHERE id = 'legacy-1'").get() as any;
  assert.equal(kept.stake, "10.00");
  assert.equal(kept.status, "void");

  // Seed the referenced entities so the foreign keys are satisfied.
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

  // The point of the migration: a void bet can be replaced on the same panel.
  db.db
    .prepare(
      `INSERT INTO bets (id, round_id, operator_id, player_id, panel, req_id, stake, currency, payout, status)
       VALUES ('new-1', 'round-1', 'op1', 'p1', 1, 'req-2', '10.00', 'INR', '0', 'placed')`,
    )
    .run();
  const count = (
    db.db.prepare("SELECT COUNT(*) AS n FROM bets WHERE round_id='round-1' AND player_id='p1' AND panel=1").get() as any
  ).n;
  assert.equal(count, 2);

  // But two live bets on one panel are still impossible.
  assert.throws(
    () =>
      db.db
        .prepare(
          `INSERT INTO bets (id, round_id, operator_id, player_id, panel, req_id, stake, currency, payout, status)
           VALUES ('new-2', 'round-1', 'op1', 'p1', 1, 'req-3', '10.00', 'INR', '0', 'placed')`,
        )
        .run(),
    /UNIQUE/,
  );
});
