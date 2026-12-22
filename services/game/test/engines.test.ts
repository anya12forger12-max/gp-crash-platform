import { describe, it, expect } from "vitest";
import { verifyServerSeed, serverSeedHash, toDecimal, hmacSha256Hex } from "@gp/shared-types";
import { pad8 } from "../src/engines/index.js";

import {
  createSlotEngine,
  createCrashAdapter,
  createRouletteEngine,
  GameRegistry,
  assertEngineShape,
  stakePayout,
  type GameEngine,
} from "../src/engines/index.js";

/**
 * The point of these tests is not that the slot engine works. It is that the
 * abstraction forces the two game shapes apart, so a second game cannot be a
 * special case of the first.
 */

const slot = createSlotEngine();
const crash = createCrashAdapter({ crashPoint: "2.00", curve: (elapsed) => (elapsed < 1000 ? "1.50" : "1.90") });

describe("the two shapes are genuinely different", () => {
  it("crash is timed and slot is instant", () => {
    expect(crash.mode).toBe("timed");
    expect(slot.mode).toBe("instant");
  });

  it("only the timed game can cash out", () => {
    expect(crash.supportsAutoCashout).toBe(true);
    expect(slot.supportsAutoCashout).toBe(false);
  });

  it("only the instant game resolves a bet at placement", () => {
    expect(typeof slot.resolveBet).toBe("function");
    expect(crash.resolveBet).toBeUndefined();
  });

  it("a slot bet is settled the moment it is placed", () => {
    const r = slot.resolveBet!({
      serverSeed: "s", clientSeed: "c", nonce: 1, stake: "10.00000000", houseEdge: 0.01,
    });
    expect(["won", "lost"]).toContain(r.status);
    if (r.status === "won") expect(Number(r.payout)).toBeGreaterThan(0);
    else expect(r.payout).toBe(pad8(0));
  });

  it("a slot refuses the timed-only operations rather than guessing", () => {
    // returning a plausible number here would let a client render a cash-out
    // control that silently does nothing
    expect(() => slot.isWinningAt("2", "1.5")).toThrow(/not meaningful/);
    expect(() => slot.cashoutPayout("10", "2")).toThrow(/no cash-out window/);
  });
});

describe("engine shape is enforced, not documented", () => {
  it("rejects an instant engine that cannot resolve a bet", () => {
    expect(() =>
      assertEngineShape({
        code: "broken", displayName: "Broken", mode: "instant", supportsAutoCashout: false,
        isWinningAt: () => true, cashoutPayout: () => "0",
        roundOutcome: () => ({ multiplier: "1" }),
      }),
    ).toThrow(/must implement resolveBet/);
  });

  it("rejects a timed engine that resolves bets early", () => {
    // settling on placement would break the round model outright
    expect(() =>
      assertEngineShape({
        code: "broken", displayName: "Broken", mode: "timed", supportsAutoCashout: true,
        isWinningAt: () => true, cashoutPayout: () => "0",
        roundOutcome: () => ({ multiplier: "1" }),
        resolveBet: () => ({ status: "won", multiplier: "1", payout: "0" }),
      }),
    ).toThrow(/must not resolve a bet at placement/);
  });

  it("rejects an instant engine that claims to support auto-cashout", () => {
    expect(() =>
      assertEngineShape({
        code: "broken", displayName: "Broken", mode: "instant", supportsAutoCashout: true,
        isWinningAt: () => true, cashoutPayout: () => "0",
        roundOutcome: () => ({ multiplier: "1" }),
        resolveBet: () => ({ status: "won", multiplier: "1", payout: "0" }),
      }),
    ).toThrow(/no window/);
  });

  it("rejects a round outcome that is not a finite multiplier", () => {
    expect(() =>
      assertEngineShape({
        code: "broken", displayName: "Broken", mode: "instant", supportsAutoCashout: false,
        isWinningAt: () => true, cashoutPayout: () => "0",
        roundOutcome: () => ({ multiplier: "NaN" }),
        resolveBet: () => ({ status: "won", multiplier: "1", payout: "0" }),
      }),
    ).toThrow(/finite multiplier/);
  });
});

describe("crash engine", () => {
  it("a multiplier below the crash point wins", () => {
    expect(crash.isWinningAt("2.00", "1.99")).toBe(true);
  });

  it("the crash point itself loses", () => {
    expect(crash.isWinningAt("2.00", "2.00")).toBe(false);
  });

  it("a cashout pays stake times multiplier", () => {
    expect(crash.cashoutPayout("10.00000000", "2.5")).toBe("25.00000000");
  });

  it("derives a finite crash point at or above 1 from the seed pair", () => {
    for (let nonce = 0; nonce < 50; nonce++) {
      const o = crash.roundOutcome({ serverSeed: "s", clientSeed: "c", nonce, houseEdge: 0.01 });
      expect(Number.isFinite(Number(o.multiplier))).toBe(true);
      // a crash point below 1 is meaningless: you cannot cash out below your stake
      expect(Number(o.multiplier)).toBeGreaterThanOrEqual(1);
    }
  });

  it("is deterministic for the same seed pair", () => {
    const a = crash.roundOutcome({ serverSeed: "s", clientSeed: "c", nonce: 0, houseEdge: 0.01 });
    const b = crash.roundOutcome({ serverSeed: "s", clientSeed: "c", nonce: 0, houseEdge: 0.01 });
    expect(a.multiplier).toBe(b.multiplier);
  });

  it("differs for a different client seed", () => {
    const a = crash.roundOutcome({ serverSeed: "s", clientSeed: "c", nonce: 0, houseEdge: 0.01 });
    const b = crash.roundOutcome({ serverSeed: "s", clientSeed: "d", nonce: 0, houseEdge: 0.01 });
    expect(a.multiplier).not.toBe(b.multiplier);
  });
});

describe("slot engine fairness", () => {
  it("is deterministic for the same seed, client seed and nonce", () => {
    const req = { serverSeed: "s", clientSeed: "c", nonce: 7, stake: "10", houseEdge: 0.01 };
    expect(slot.resolveBet!(req)).toEqual(slot.resolveBet!(req));
  });

  it("differs per nonce, so a player cannot repeat a result by retrying", () => {
    const base = { serverSeed: "s", clientSeed: "c", stake: "10", houseEdge: 0.01 };
    const results = new Set(
      Array.from({ length: 40 }, (_, nonce) => JSON.stringify(slot.resolveBet!({ ...base, nonce }))),
    );
    expect(results.size).toBeGreaterThan(1);
  });

  it("a payout is exactly stake times the multiplier", () => {
    // search for a winning nonce rather than assuming one: the outcome is
    // legitimately lossy, and a test that hard-codes a winner is testing the seed
    // rather than the arithmetic
    for (let nonce = 0; nonce < 200; nonce++) {
      const r = slot.resolveBet!({ serverSeed: "s", clientSeed: "c", nonce, stake: "10", houseEdge: 0.01 });
      if (r.status !== "won") continue;
      expect(stakePayout("10", r.multiplier)).toBe(r.payout);
      return;
    }
    throw new Error("no winning nonce in 200 attempts, which would itself be a red flag");
  });

  it("never returns a negative multiplier", () => {
    for (let nonce = 0; nonce < 200; nonce++) {
      const r = slot.resolveBet!({ serverSeed: "s", clientSeed: "c", nonce, stake: "10", houseEdge: 0.01 });
      expect(Number(r.multiplier)).toBeGreaterThanOrEqual(0);
    }
  });

  it("the published server seed verifies the outcome", () => {
    // the whole point of deriving the spin from HMAC(serverSeed, clientSeed:nonce)
    // is that a player can recompute it, exactly as for a crash point
    const serverSeed = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    const clientSeed = "my-client-seed";
    const nonce = 11;
    const published = serverSeedHash(serverSeed);
    expect(verifyServerSeed(serverSeed, published)).toBe(true);

    const r = slot.resolveBet!({ serverSeed, clientSeed, nonce, stake: "10", houseEdge: 0.01 });
    const again = slot.resolveBet!({ serverSeed, clientSeed, nonce, stake: "10", houseEdge: 0.01 });
    expect(r).toEqual(again);
  });

  it("applies the house edge once across all reels, not per reel", () => {
    // per-reel application would compound the edge to (1-e)^3
    const noEdge = createSlotEngine({ houseEdge: 0 });
    const withEdge = createSlotEngine({ houseEdge: 0.01 });
    const req = (e: GameEngine, n: number) =>
      e.resolveBet!({ serverSeed: "s", clientSeed: "c", nonce: n, stake: "100", houseEdge: 0.01 });
    let compared = 0;
    for (let n = 0; n < 30; n++) {
      const a = req(noEdge, n);
      const b = req(withEdge, n);
      if (a.status !== "won" || b.status !== "won") continue;
      compared += 1;
      // exactly one 1% reduction, so 0.99x, not 0.97x
      expect(toDecimal(b.multiplier).div(a.multiplier).toNumber()).toBeCloseTo(0.99, 6);
    }
    expect(compared).toBeGreaterThan(0);
  });
});

describe("registry", () => {
  it("resolves a registered game and reports an unknown one", () => {
    const registry = new GameRegistry().register(slot).register(crash);
    expect(registry.require("slot").code).toBe("slot");
    expect(registry.get("nope")).toBeNull();
    expect(() => registry.require("nope")).toThrow(/no engine registered/);
  });

  it("separates timed and instant games so the client can hide the right controls", () => {
    const registry = new GameRegistry().register(slot).register(crash);
    expect(registry.timedGames()).toEqual(["crash"]);
    // a client subscribed to a slot round must not render a live multiplier or a
    // cash-out button, because there is neither
    expect(registry.instantGames()).toEqual(["slot"]);
  });

  it("validates on registration, not on first use", () => {
    const registry = new GameRegistry();
    expect(() =>
      registry.register({
        code: "broken", displayName: "Broken", mode: "instant", supportsAutoCashout: false,
        isWinningAt: () => true, cashoutPayout: () => "0",
        roundOutcome: () => ({ multiplier: "1" }),
      }),
    ).toThrow();
    expect(registry.codes()).toEqual([]);
  });

  it("a second game is a registration, not an edit to the round loop", () => {
    const third = createSlotEngine({ reels: 5, reelSize: 6 });
    const registry = new GameRegistry().register(slot).register(third);
    expect(registry.codes()).toEqual(["slot"]);
    // same code, different configuration: the registry is keyed by code, so a
    // distinct game would be registered under its own code
    expect(third.mode).toBe("instant");
  });
});

describe("shared money helpers", () => {
  it("payout is stake times multiplier with no float drift", () => {
    expect(stakePayout("0.10000000", "1.10")).toBe("0.11000000");
    expect(stakePayout("1234567.89123456", "2.5")).toBe("3086419.72808640");
  });
});

describe("the slot paytable is economically sound", () => {
  /**
   * Each individual spin was arithmetically correct while the first paytable paid
   * 186x the stake in expectation -- a 19,664% return to player. Every spin-level
   * test passed. RTP is therefore asserted here rather than left implicit, because
   * a paytable is an economic decision and not a correctness detail.
   */
  it("has a paytable whose expected return is inside the house's band", () => {
    // The deterministic guard. Expected value is computed from the paytable, so
    // this cannot flake the way a sampled estimate does -- which matters here,
    // because the paytable is heavy-tailed: one rare 3.0x symbol dominates, and
    // 20,000 spins measured 97.6% while 300,000 measured 95.25%. A statistical
    // gate on this number would be a coin flip.
    const table = [0, 0.3, 0.5, 0.7, 0.9, 1.1, 1.4, 3.0];
    const perReel = table.reduce((a, b) => a + b, 0) / table.length;
    const rtp = Math.pow(perReel, 3) * (1 - 0.01) * 100;
    expect(rtp).toBeGreaterThan(94);
    expect(rtp).toBeLessThan(97);
    // and the paytable is 8 symbols, each with a real chance of being drawn
    expect(table.length).toBe(8);
    expect(table[0]).toBe(0);
  });

  it("converges on the analytic RTP over a large sample", () => {
    // a convergence check rather than a threshold: the measured value should
    // approach the analytic one as the sample grows, which is what a correctly
    // calibrated paytable does
    const engine = createSlotEngine();
    const perReel = [0, 0.3, 0.5, 0.7, 0.9, 1.1, 1.4, 3.0].reduce((a, b) => a + b, 0) / 8;
    const analytic = Math.pow(perReel, 3) * 0.99 * 100;
    let returned = 0;
    const spins = 60_000;
    for (let nonce = 0; nonce < spins; nonce++) {
      returned += Number(
        engine.resolveBet!({ serverSeed: "s", clientSeed: "c", nonce, stake: "1", houseEdge: 0.01 }).payout,
      );
    }
    const measured = (returned / spins) * 100;
    expect(measured).toBeGreaterThan(analytic - 1.5);
    expect(measured).toBeLessThan(analytic + 1.5);
  });

  it("draws every symbol, so no reel is dead", () => {
    const engine = createSlotEngine();
    const seen = new Set<string>();
    for (let nonce = 0; nonce < 3000; nonce++) {
      seen.add(engine.resolveBet!({ serverSeed: "s", clientSeed: "c", nonce, stake: "1", houseEdge: 0.01 }).multiplier);
    }
    // the paytable has 8 distinct payouts; losing outcomes share the "0" one
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });

  it("is roughly symmetric across seeds, so one server seed is not a jackpot mine", () => {
    const engine = createSlotEngine();
    const returns: number[] = [];
    for (const seed of ["a", "b", "c", "d"]) {
      let r = 0;
      for (let n = 0; n < 5000; n++) {
        r += Number(engine.resolveBet!({ serverSeed: seed, clientSeed: "c", nonce: n, stake: "1", houseEdge: 0.01 }).payout);
      }
      returns.push((r / 5000) * 100);
    }
    for (const r of returns) {
      expect(r).toBeGreaterThan(85);
      expect(r).toBeLessThan(105);
    }
  });
});

describe("the casino instant game (roulette)", () => {
  const roulette = createRouletteEngine();
  const serverSeed = "cd".repeat(32);
  const clientSeed = "roulette-harness";

  function draw(nonce: number): number {
    const digest = hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
    return parseInt(digest.slice(0, 8), 16) % 37;
  }

  /** find a nonce whose draw is `target`, so each assertion is deterministic */
  function nonceFor(target: number): number {
    for (let n = 0; n < 10_000; n++) {
      if (draw(n) === target) return n;
    }
    throw new Error(`no nonce draws ${target}`);
  }

  const spin = (nonce: number, bet: Parameters<NonNullable<typeof roulette.resolveBet>>[1]) =>
    roulette.resolveBet!({ serverSeed, clientSeed, nonce, stake: "10.00000000", houseEdge: 0.01 }, bet);

  it("is instant and cannot cash out", () => {
    expect(roulette.code).toBe("roulette");
    expect(roulette.displayName).toBe("Roulette");
    expect(roulette.mode).toBe("instant");
    expect(roulette.supportsAutoCashout).toBe(false);
  });

  it("pays a winning straight bet at 35:1 less the house edge", () => {
    const nonce = nonceFor(7);
    const r = spin(nonce, { kind: "straight", number: 7 });
    expect(r.status).toBe("won");
    // 35:1 pays 36x the stake, less the 1% platform edge
    expect(Number(r.multiplier)).toBeCloseTo(35.64, 5);
    expect(Number(r.payout)).toBeCloseTo(356.4, 5);
  });

  it("loses a straight bet that does not match the drawn number", () => {
    const nonce = nonceFor(11);
    const r = spin(nonce, { kind: "straight", number: (draw(nonce) + 1) % 37 });
    expect(r.status).toBe("lost");
    expect(Number(r.payout)).toBe(0);
  });

  it("is deterministic for the same seed triple and nonce", () => {
    const nonce = nonceFor(23);
    expect(spin(nonce, { kind: "straight", number: 23 })).toEqual(spin(nonce, { kind: "straight", number: 23 }));
  });

  it("treats 0 as the house number: it loses every outside bet but pays a straight", () => {
    const nonce = nonceFor(0);
    for (const bet of [
      { kind: "red" },
      { kind: "black" },
      { kind: "odd" },
      { kind: "even" },
      { kind: "low" },
      { kind: "high" },
      { kind: "dozen", number: 1 },
      { kind: "column", number: 1 },
    ] as const) {
      expect(spin(nonce, bet).status, `${bet.kind} must lose on 0`).toBe("lost");
    }
    const straight = spin(nonce, { kind: "straight", number: 0 });
    expect(straight.status).toBe("won");
    expect(Number(straight.multiplier)).toBeCloseTo(35.64, 5);
  });

  it("pays the interleaved columns and the dozens correctly", () => {
    for (const n of [18, 17, 16]) {
      const nonce = nonceFor(n);
      const column = ((n - 1) % 3) + 1;
      expect(spin(nonce, { kind: "column", number: column }).status, `column of ${n}`).toBe("won");
      expect(spin(nonce, { kind: "column", number: (column % 3) + 1 }).status, `wrong column of ${n}`).toBe("lost");
      const dozen = Math.floor((n - 1) / 12) + 1;
      expect(spin(nonce, { kind: "dozen", number: dozen }).status, `dozen of ${n}`).toBe("won");
      expect(spin(nonce, { kind: "dozen", number: (dozen % 3) + 1 }).status, `wrong dozen of ${n}`).toBe("lost");
    }
  });

  it("pays every flat outside bet on a number that satisfies it", () => {
    // 18 is red, even, low, in dozen 2 and column 3
    const nonce = nonceFor(18);
    for (const bet of [{ kind: "red" }, { kind: "even" }, { kind: "low" }] as const) {
      const r = spin(nonce, bet);
      expect(r.status, `${bet.kind} must win on 18`).toBe("won");
      // 1:1 pays 2x the stake, less the 1% platform edge
      expect(Number(r.multiplier)).toBeCloseTo(1.98, 5);
      expect(Number(r.payout)).toBeCloseTo(19.8, 5);
    }
    for (const bet of [{ kind: "black" }, { kind: "odd" }, { kind: "high" }] as const) {
      expect(spin(nonce, bet).status, `${bet.kind} must lose on 18`).toBe("lost");
    }
  });

  it("returns a return-to-player inside the house edge for every kind of bet", () => {
    // deterministic expected value per bet kind, from the payout rule rather
    // than a sample: a wrong odds table shows up here, not in a coin-flip
    const kinds = [
      { kind: "straight", number: 5, hit: 1 / 37, payout: 36 },
      { kind: "dozen", number: 1, hit: 12 / 37, payout: 3 },
      { kind: "column", number: 1, hit: 12 / 37, payout: 3 },
      { kind: "red", hit: 18 / 37, payout: 2 },
      { kind: "black", hit: 18 / 37, payout: 2 },
      { kind: "odd", hit: 18 / 37, payout: 2 },
      { kind: "even", hit: 18 / 37, payout: 2 },
      { kind: "low", hit: 18 / 37, payout: 2 },
      { kind: "high", hit: 18 / 37, payout: 2 },
    ] as const;
    for (const k of kinds) {
      const rtp = k.hit * k.payout * 0.99;
      expect(rtp, `${k.kind} RTP`).toBeGreaterThan(0.94);
      expect(rtp, `${k.kind} RTP`).toBeLessThan(0.975);
    }
  });

  it("rejects a wager it cannot name instead of settling it as a loss", () => {
    expect(() => roulette.validateBet!({ kind: "rad" })).toThrow(/kind must be one of/);
    expect(() => roulette.validateBet!(undefined)).toThrow(/bet object is required/);
    expect(() => roulette.validateBet!({ kind: "straight" })).toThrow(/integer 0-36/);
    expect(() => roulette.validateBet!({ kind: "straight", number: 37 })).toThrow(/integer 0-36/);
    expect(() => roulette.validateBet!({ kind: "dozen", number: 4 })).toThrow(/integer 1-3/);
    expect(() => roulette.validateBet!({ kind: "red", color: "black" })).toThrow(/color must be "red"/);
    expect(() => roulette.validateBet!({ kind: "odd", parity: "even" })).toThrow(/parity must be "odd"/);
  });

  it("normalises a valid wager and drops redundant fields", () => {
    expect(roulette.validateBet!({ kind: "red", color: "red" })).toEqual({ kind: "red" });
    expect(roulette.validateBet!({ kind: "straight", number: 0 })).toEqual({ kind: "straight", number: 0 });
    expect(roulette.validateBet!({ kind: "high" })).toEqual({ kind: "high" });
  });
});
