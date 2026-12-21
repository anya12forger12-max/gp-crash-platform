import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCrashPoint,
  serverSeedHash,
  verifyServerSeed,
  crashFromBits,
  first52Bits,
  hmacSha256Hex,
} from "../src/fairness.js";
import Decimal from "decimal.js";

/* Quality gates from the PDFs: determinism + RTP simulation. */

test("determinism: same seed, client seed and nonce always give the same crash point", () => {
  const a = computeCrashPoint("a".repeat(64), "client-1", 42);
  const b = computeCrashPoint("a".repeat(64), "client-1", 42);
  const c = computeCrashPoint("a".repeat(64), "client-1", 43);
  assert.equal(a.toString(), b.toString());
  assert.notEqual(a.toString(), c.toString());
});

test("commitment: SHA-256 of the seed matches the published hash", () => {
  const seed = "s3cr3t-s33d";
  const hash = serverSeedHash(seed);
  assert.equal(hash.length, 64);
  assert.equal(verifyServerSeed(seed, hash), true);
  assert.equal(verifyServerSeed("other", hash), false);
});

test("crash point is always >= 1.00", () => {
  for (let i = 0; i < 500; i++) {
    const crash = computeCrashPoint(`seed-${i}`, "c", i);
    assert.ok(crash.gte(1), `crash ${crash} < 1`);
  }
});

test("RTP simulation: cashing out at 2.00x converges to ~99% over many rounds", () => {
  // P(crash >= m) * m = 1 - house_edge for any m.
  const rounds = 200_000;
  const target = 2;
  let staked = 0;
  let returned = 0;
  for (let i = 0; i < rounds; i++) {
    const crash = computeCrashPoint(`rtp-seed-${i}`, "rtp-client", i, "0.01");
    staked += 1;
    if (crash.gte(target)) returned += target;
  }
  const rtp = returned / staked;
  // 200k rounds: generous tolerance around 0.99.
  assert.ok(Math.abs(rtp - 0.99) < 0.02, `RTP ${rtp} not close to 0.99`);
});

test("distribution: P(crash >= m) ~= edge / m", () => {
  const rounds = 100_000;
  const edge = 0.99;
  for (const m of [1.5, 2, 5]) {
    let atLeast = 0;
    for (let i = 0; i < rounds; i++) {
      const crash = computeCrashPoint(`dist-${i}`, "c", i, "0.01");
      if (crash.gte(m)) atLeast += 1;
    }
    const observed = atLeast / rounds;
    const expected = edge / m;
    assert.ok(
      Math.abs(observed - expected) < 0.02,
      `P(crash>=${m}) observed ${observed} expected ${expected}`,
    );
  }
});

test("52-bit extraction stays below 2^52", () => {
  const bits = first52Bits(hmacSha256Hex("k", "msg"));
  assert.ok(bits.lt(new Decimal(2).pow(52)));
  assert.ok(bits.gte(0));
});

test("instant-crash share is ~house edge of rounds at 1.00", () => {
  // The h % (1/edge) == 0 branch plus formula floor produce the 1.00 floor.
  const rounds = 100_000;
  let ones = 0;
  for (let i = 0; i < rounds; i++) {
    const crash = computeCrashPoint(`one-${i}`, "c", i, "0.01");
    if (crash.lte(1)) ones += 1;
  }
  // With edge=0.99, P(crash < 1.01) ~= 1 - 0.99/1.01 ~= 2%.
  const p = ones / rounds;
  assert.ok(p > 0.005 && p < 0.04, `P(crash==1.00) ${p}`);
});
