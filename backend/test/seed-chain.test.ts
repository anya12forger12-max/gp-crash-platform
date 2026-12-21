import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CrashDatabase } from "../src/db.js";
import { WalletService } from "../src/wallet.js";
import { GameEngine } from "../src/engine.js";
import { DEFAULT_CONFIG } from "../src/types.js";
import { serverSeedHash, sha256Hex } from "../src/fairness.js";

/* Fairness chain gate: the server seed of a round must be fixed before its
   client seed is known. Round N+1's server seed is generated (and its hash
   published) during round N, while its client seed is round N's revealed
   server seed. This removes the operator's ability to grind seeds for a
   favorable crash point while still publishing a valid commitment. */

test("server seed is pre-committed and the client seed chains from the last round", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aviator-chain-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new CrashDatabase(join(dir, "chain.db"));
  const wallet = new WalletService(db, {});
  const config = { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 };
  const metaKey = "pending_server_seed:op1:room1";

  const engine = new GameEngine(db, wallet, config);
  const first = engine.startRound("op1", "room1");
  engine.shutdown();

  const row1 = db.getRound(first.id)!;
  const committedNext = db.getMeta(metaKey);
  assert.ok(committedNext, "next server seed must be persisted");
  assert.notEqual(committedNext, row1.server_seed);
  assert.equal(row1.seed_hash, serverSeedHash(row1.server_seed!));
  // The public commitment for the next round is hash(next seed).
  assert.equal(row1.next_seed_hash, serverSeedHash(committedNext));

  // Simulate a restart: a fresh engine recovers round 1 and starts round 2.
  const engine2 = new GameEngine(db, wallet, config);
  t.after(() => {
    engine2.shutdown();
    db.close();
  });
  const second = engine2.startRound("op1", "room1");
  const row2 = db.getRound(second.id)!;

  // Round 2 uses exactly the seed committed during round 1...
  assert.equal(row2.server_seed, committedNext);
  // ...its published commitment is the link back to round 1...
  assert.equal(row2.seed_hash, row1.next_seed_hash);
  // ...and its client seed is derived from round 1's revealed seed, so the
  // operator could not have picked row2's seed after seeing it.
  assert.equal(row2.client_seed, sha256Hex(row1.server_seed!));

  // A fresh seed is committed for round 3.
  const committedNext2 = db.getMeta(metaKey);
  assert.ok(committedNext2);
  assert.notEqual(committedNext2, committedNext);
  assert.equal(row2.next_seed_hash, serverSeedHash(committedNext2));
});

test("rounds expose the seed chain through the public API shape", (t) => {
  const db = new CrashDatabase(":memory:");
  const wallet = new WalletService(db, {});
  const engine = new GameEngine(db, wallet, { ...DEFAULT_CONFIG, bettingWindowMs: 60_000 });
  t.after(() => {
    engine.shutdown();
    db.close();
  });
  const round = engine.startRound("op1", "room1");
  const row = db.getRound(round.id)!;
  assert.match(row.next_seed_hash ?? "", /^[0-9a-f]{64}$/);
  assert.match(row.seed_hash, /^[0-9a-f]{64}$/);
  assert.match(row.client_seed ?? "", /^[0-9a-f]{16,64}$/);
});
