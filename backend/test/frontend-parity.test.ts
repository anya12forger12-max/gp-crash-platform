import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCrashPoint, multiplierAtElapsedMs } from "../src/fairness.js";
import { multiplierAt } from "../../frontend/src/lib/multiplier.ts";
import { computeCrashPointBrowser } from "../../frontend/src/lib/verify.ts";

/* Parity gates between the authoritative server math and the browser copies:
   a divergence would either break the player-facing verifier or make the
   client display a different multiplier than the server pays. */

test("client and server multiplier formulas agree", () => {
  for (let ms = 0; ms <= 200_000; ms += 173) {
    assert.equal(multiplierAt(ms), Number(multiplierAtElapsedMs(ms)), `at ${ms}ms`);
  }
});

test("browser fairness verifier matches the server", async () => {
  const cases: Array<[string, string, number, string, number]> = [
    ["seed-a", "client-a", 1, "0.01", 10000],
    ["seed-b", "client-b", 42, "0.05", 10000],
    ["seed-c", "", 0, "0.01", 100],
    ["x".repeat(64), "y".repeat(32), 999_999, "0.02", 50],
    ["0".repeat(64), "z", 7, "0.10", 2],
  ];
  for (const [serverSeed, clientSeed, nonce, houseEdge, cap] of cases) {
    const server = computeCrashPoint(serverSeed, clientSeed, nonce, houseEdge, cap).toFixed(2);
    const browser = await computeCrashPointBrowser(serverSeed, clientSeed, nonce, houseEdge, undefined, cap);
    assert.equal(browser.crashPoint, server, `seed=${serverSeed.slice(0, 8)} nonce=${nonce}`);
  }
});

test("browser verifier checks the seed commitment", async () => {
  const result = await computeCrashPointBrowser("commit-seed", "c", 1, "0.01", undefined, 10000);
  assert.equal(result.commitmentMatches, null);
  const matched = await computeCrashPointBrowser("commit-seed", "c", 1, "0.01", result.seedHash, 10000);
  assert.equal(matched.commitmentMatches, true);
  const mismatched = await computeCrashPointBrowser("commit-seed", "c", 1, "0.01", "0".repeat(64), 10000);
  assert.equal(mismatched.commitmentMatches, false);
});

test("browser verifier rejects an invalid house edge", async () => {
  await assert.rejects(
    () => computeCrashPointBrowser("s", "c", 1, "1.5", undefined, 10000),
    /Invalid house edge/,
  );
});
