import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import {
  computeCrashPoint,
  crashFromBits,
  first52Bits,
  hmacSha256Hex,
  multiplierAtElapsedMs,
  serverSeedHash,
  verifyServerSeed,
} from "../src/fairness.js";
import {
  moneyAdd,
  moneySub,
  toMoney,
} from "../src/money.js";

describe("money", () => {
  it("rounds to 8 decimals", () => {
    expect(toMoney("1.123456789")).toBe("1.12345679");
  });

  it("adds/subtracts decimals without float drift", () => {
    expect(moneyAdd("0.1", "0.2")).toBe("0.3");
    expect(moneySub("0.3", "0.1")).toBe("0.2");
  });
});

describe("provably fair", () => {
  it("produces deterministic crash points for known inputs", () => {
    const serverSeed = "abc123seed";
    const clientSeed = "clientX";
    const crash = computeCrashPoint(serverSeed, clientSeed, 0);
    expect(crash.isFinite()).toBe(true);
    expect(crash.gte(1.0)).toBe(true);
    // reproducibility
    expect(computeCrashPoint(serverSeed, clientSeed, 0).eq(crash)).toBe(true);
  });

  it("never returns a crash below 1.00x", () => {
    for (let i = 0; i < 50; i += 1) {
      const crash = computeCrashPoint(`seed-${i}`, "client", i);
      expect(crash.gte(1.0)).toBe(true);
    }
  });

  it("first52Bits works for an all-zero digest", () => {
    expect(first52Bits("0".repeat(64)).toString()).toBe("0");
  });

  it("crashFromBits caps at 10000x", () => {
    const tiny = new Decimal("1").div("1000000");
    expect(crashFromBits(tiny).lte(10000)).toBe(true);
  });

  it("hmac round trip is reproducible", () => {
    expect(hmacSha256Hex("s", "m")).toBe(hmacSha256Hex("s", "m"));
    expect(hmacSha256Hex("s", "m")).not.toBe(hmacSha256Hex("s", "n"));
  });

  it("server seed commitment is pure SHA-256 and verifiable independently", () => {
    // Known vector: SHA256("abc") == ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    const seed = "abc";
    const commitment = serverSeedHash(seed);
    expect(commitment).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(verifyServerSeed(seed, commitment)).toBe(true);
    expect(verifyServerSeed("other-seed", commitment)).toBe(false);
  });
});

describe("multiplier formula", () => {
  it("starts at 1.00 and grows monotonically", () => {
    const t0 = multiplierAtElapsedMs(0);
    const t1 = multiplierAtElapsedMs(1000);
    const t2 = multiplierAtElapsedMs(2000);
    expect(t0).toBe("1");
    expect(Number(t1) >= Number(t0)).toBe(true);
    expect(Number(t2) >= Number(t1)).toBe(true);
  });

  it("matches the spec formula floor(100*e^(0.00006*t))/100", () => {
    expect(multiplierAtElapsedMs(10000)).toBe("1.82");
  });
});
