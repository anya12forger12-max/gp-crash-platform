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
import { paginationQuerySchema } from "../src/api.js";

describe("money", () => {
  it("rounds to 8 decimals", () => {
    expect(toMoney("1.123456789")).toBe("1.12345679");
  });

  it("emits fixed-point notation even for minor-unit and very large values", () => {
    expect(toMoney("0.00000001")).toBe("0.00000001");
    expect(toMoney("1e-8")).toBe("0.00000001");
    expect(toMoney("0.000000010")).toBe("0.00000001");
    expect(toMoney("1.123456789")).not.toMatch(/[eE]/);
    expect(toMoney("1e3")).toBe("1000");
  });

  it("adds/subtracts decimals without float drift", () => {
    expect(moneyAdd("0.1", "0.2")).toBe("0.3");
    expect(moneySub("0.3", "0.1")).toBe("0.2");
  });
});

describe("pagination", () => {
  it("accepts a service-owned compound cursor instead of assuming a bare UUID", () => {
    const cursor = "2026-11-28T05:00:00.000Z|aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
    expect(paginationQuerySchema.parse({ cursor }).cursor).toBe(cursor);
    expect(paginationQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ cursor: "x".repeat(257) }).success).toBe(false);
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

  it("converges to the declared house edge over a large deterministic round simulation", () => {
    // Prompt 3 §18: a fixed target must return ~1 - houseEdge over many rounds.
    // The sample is deterministic (derived from the round index), so CI never
    // sees a flaky statistical test; 50k rounds is enough to keep tolerance tight.
    const rounds = 50_000;
    const target = 2;
    const edge = 0.01;
    let returned = 0;
    let survived = 0;
    for (let i = 0; i < rounds; i += 1) {
      const crash = computeCrashPoint(`sim-seed-${i}`, "sim-client", i, edge);
      if (crash.gte(target)) {
        returned += target;
        survived += 1;
      }
    }
    const rtp = returned / rounds;
    expect(rtp).toBeGreaterThan(0.97);
    expect(rtp).toBeLessThan(1.01);
    // The crash distribution also has to be plausible: roughly half the rounds
    // clear 2x, and no round may clear the 10000x cap.
    expect(survived / rounds).toBeGreaterThan(0.46);
    expect(survived / rounds).toBeLessThan(0.54);
    expect(computeCrashPoint("cap-seed", "c", 0, edge).lte(10000)).toBe(true);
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
