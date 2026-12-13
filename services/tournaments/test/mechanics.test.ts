import { describe, it, expect } from "vitest";
import { toDecimal } from "@gp/shared-types";

import {
  evaluateEntry,
  rank,
  settle,
  prizeReference,
  type Tournament,
  type EntryInput,
} from "../src/mechanics.js";
import { tournamentsEnvSchema } from "../src/env.js";

const env = tournamentsEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  ENTRY_FEE_CAP: "100",
  MAX_ENTRIES: 1000,
  PRIZE_TO_STAKE_MINIMUM: "0.5",
  LOG_LEVEL: "silent",
});

const tournament = (over: Partial<Tournament> = {}): Tournament => ({
  id: "t1",
  code: "spring-open",
  name: "Spring Open",
  entryFee: "10.00000000",
  prizePool: "0.00000000",
  maxEntries: 500,
  startsAt: "2026-10-01T00:00:00.000Z",
  endsAt: "2026-10-02T00:00:00.000Z",
  status: "open",
  payoutLadder: ["0.6", "0.25", "0.15"],
  createdAt: "2026-09-20T00:00:00.000Z",
  ...over,
});

function entry(over: Partial<EntryInput> = {}) {
  return {
    tournament: tournament(),
    alreadyEntered: false,
    currentEntries: 0,
    fee: "10.00000000",
    env: { entryFeeCap: env.ENTRY_FEE_CAP, maxEntries: env.MAX_ENTRIES },
    balance: "100.00000000",
    ...over,
  } satisfies EntryInput;
}

describe("entry", () => {
  it("admits a player and grows the pool by exactly the fee", () => {
    const r = evaluateEntry(entry());
    expect(r).toMatchObject({ action: "admit", fee: "10.00000000", pool: "10.00000000" });
  });

  it("accumulates the pool across entries without drift", () => {
    let pool = "0.00000000";
    for (let i = 0; i < 7; i++) {
      const r = evaluateEntry(entry({ currentEntries: i, tournament: tournament({ prizePool: pool }) }));
      if (r.action !== "admit") throw new Error("expected admit");
      pool = r.pool;
    }
    expect(pool).toBe("70.00000000");
  });

  it("skips an excluded account before charging anything", () => {
    // the entry fee is a payment, so this is the first gate
    expect(evaluateEntry(entry({ excluded: true }))).toMatchObject({ action: "skip" });
  });

  it("refuses entry once the loss limit is reached", () => {
    const r = evaluateEntry(entry({ lossLimit: "50", netLossInWindow: "50" }));
    expect(r).toMatchObject({ action: "reject", code: "LOSS_LIMIT_REACHED" });
  });

  it("refuses an entry fee larger than the remaining loss headroom", () => {
    const r = evaluateEntry(entry({ lossLimit: "50", netLossInWindow: "45" }));
    expect(r).toMatchObject({ action: "reject", code: "ENTRY_EXCEEDS_LOSS_HEADROOM" });
  });

  it("allows an entry that fits in the remaining headroom", () => {
    // remaining is 40, fee is 10
    const r = evaluateEntry(entry({ lossLimit: "50", netLossInWindow: "10" }));
    expect(r.action).toBe("admit");
  });

  it("works for a player with zero losses, which is the common case", () => {
    // a zero loss must not skip the check the way a rejected "0" amount would
    const r = evaluateEntry(entry({ lossLimit: "50", netLossInWindow: "0" }));
    expect(r.action).toBe("admit");
  });

  it("refuses a fee above the deployment ceiling", () => {
    const r = evaluateEntry(entry({ fee: "500", tournament: tournament({ entryFee: "500", prizePool: "500" }) }));
    expect(r).toMatchObject({ action: "reject", code: "ENTRY_FEE_EXCEEDS_CEILING" });
  });

  it("refuses a fee that does not match the tournament", () => {
    expect(evaluateEntry(entry({ fee: "25" }))).toMatchObject({ action: "reject", code: "ENTRY_FEE_MISMATCH" });
  });

  it("refuses a zero or malformed fee", () => {
    for (const bad of ["0", "-5", "abc", "Infinity", ""]) {
      expect(evaluateEntry(entry({ fee: bad })), bad).toMatchObject({ action: "reject" });
    }
  });

  it("refuses when the player cannot afford it", () => {
    expect(evaluateEntry(entry({ balance: "5" }))).toMatchObject({ action: "reject", code: "INSUFFICIENT_BALANCE" });
  });

  it("refuses a duplicate entry", () => {
    expect(evaluateEntry(entry({ alreadyEntered: true }))).toMatchObject({ action: "skip" });
  });

  it("refuses a full tournament", () => {
    expect(evaluateEntry(entry({ currentEntries: 500 }))).toMatchObject({ action: "reject", code: "TOURNAMENT_FULL" });
  });

  it("refuses entry once the tournament is no longer open", () => {
    for (const status of ["running", "finished", "settled", "cancelled"] as const) {
      expect(evaluateEntry(entry({ tournament: tournament({ status }) })), status).toMatchObject({ action: "skip" });
    }
  });
});

describe("ranking", () => {
  it("orders by winnings descending", () => {
    const r = rank([
      { userId: "a", username: "a", winnings: "10", bestMultiplier: "1" },
      { userId: "b", username: "b", winnings: "50", bestMultiplier: "1" },
    ]);
    expect(r.map((x) => x.userId)).toEqual(["b", "a"]);
  });

  it("breaks ties on best multiplier, then deterministically on user id", () => {
    const r = rank([
      { userId: "z", username: "z", winnings: "10", bestMultiplier: "1" },
      { userId: "a", username: "a", winnings: "10", bestMultiplier: "2" },
      { userId: "m", username: "m", winnings: "10", bestMultiplier: "1" },
    ]);
    expect(r.map((x) => x.userId)).toEqual(["a", "m", "z"]);
    // the same input must give the same output every time
    expect(rank([...r].reverse().map(({ rank: _r, ...s }) => s))).toEqual(r);
  });

  it("handles monetary ties without float drift", () => {
    const r = rank([
      { userId: "a", username: "a", winnings: "0.30000000", bestMultiplier: "3" },
      { userId: "b", username: "b", winnings: "0.30000000", bestMultiplier: "3" },
    ]);
    expect(r[0]!.userId).toBe("a");
  });
});

describe("settlement", () => {
  const standings = [
    { userId: "a", username: "a", winnings: "100", bestMultiplier: "5" },
    { userId: "b", username: "b", winnings: "50", bestMultiplier: "3" },
    { userId: "c", username: "c", winnings: "25", bestMultiplier: "2" },
  ];

  it("distributes the pool by the ladder's shares", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "175.00000000" }),
      standings,
      env: { prizeToStakeMinimum: env.PRIZE_TO_STAKE_MINIMUM },
    });
    expect(r.action).toBe("settle");
    if (r.action !== "settle") return;
    expect(r.payouts.map((p) => p.amount)).toEqual(["105.00000000", "43.75000000", "26.25000000"]);
    expect(r.distributed).toBe("175.00000000");
    expect(r.undistributed).toBe("0.00000000");
  });

  it("never rounds individual payouts up past the pool; residual dust is allocated once", () => {
    const prizePool = "100.00000000";
    const r = settle({
      tournament: tournament({ status: "finished", prizePool, payoutLadder: ["1", "1", "1"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    const paid = r.payouts.reduce((total, p) => total.plus(p.amount), toDecimal(0));
    expect(paid.toFixed(8)).toBe(prizePool);
    expect(paid.lte(toDecimal(prizePool))).toBe(true);
    expect(toDecimal(r.distributed).plus(r.undistributed).toFixed(8)).toBe(prizePool);
    expect(toDecimal(r.undistributed).lt(0)).toBe(false);
  });

  it("a one-minor-unit pool cannot pay one unit to each tied payee", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "0.00000001", payoutLadder: ["1", "1", "1"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    const paid = r.payouts.reduce((total, p) => total.plus(p.amount), toDecimal(0));
    expect(paid.toFixed(8)).toBe("0.00000001");
    expect(paid.lte(toDecimal("0.00000001"))).toBe(true);
    expect(r.payouts.filter((p) => toDecimal(p.amount).gt(0))).toHaveLength(1);
  });

  it("leaves unallocated shares undistributed when fewer players ranked than payout places", () => {
    // One ranked player on a three-place ladder: only their 1/3 share (plus at
    // most one dust unit) may be paid. The rest is unallocated, not dust —
    // a per-unit dust loop over it would spin ~6.6e9 iterations.
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["1", "1", "1"] }),
      standings: standings.slice(0, 1),
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    expect(r.payouts).toHaveLength(1);
    expect(toDecimal(r.distributed).plus(r.undistributed).toFixed(8)).toBe("100.00000000");
    expect(toDecimal(r.distributed).lte(toDecimal("33.33333334"))).toBe(true);
    expect(toDecimal(r.undistributed).gte(toDecimal("66.66666666"))).toBe(true);
  });

  it("normalises a ladder that does not sum to 100% so the pool is still fully paid", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["2", "1", "1"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    // 2:1:1 of 100
    expect(r.payouts.map((p) => p.amount)).toEqual(["50.00000000", "25.00000000", "25.00000000"]);
    expect(r.distributed).toBe("100.00000000");
  });

  it("reports undistributed remainder rather than discarding it", () => {
    // two places, three winners: the third gets nothing, and that is visible
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["0.5", "0.5"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    expect(r.payouts).toHaveLength(2);
    expect(r.distributed).toBe("100.00000000");
  });

  it("pays nothing to a player who won nothing", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["1"] }),
      standings: [
        { userId: "a", username: "a", winnings: "10", bestMultiplier: "2" },
        { userId: "b", username: "b", winnings: "0", bestMultiplier: "0" },
      ],
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    expect(r.payouts).toHaveLength(1);
    expect(r.payouts[0]!.userId).toBe("a");
  });

  it("is idempotent: settling an already-settled tournament pays nothing", () => {
    // a timer firing while an operator clicks settle must not double-pay
    const r = settle({
      tournament: tournament({ status: "settled", prizePool: "100.00000000" }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    expect(r).toMatchObject({ action: "skip" });
  });

  it("skips a cancelled tournament", () => {
    expect(
      settle({ tournament: tournament({ status: "cancelled" }), standings, env: { prizeToStakeMinimum: 0 } }),
    ).toMatchObject({ action: "skip" });
  });

  it("refuses a prize pool below the documented minimum", () => {
    // a tournament paying less than it takes is a fee with a leaderboard attached
    const r = settle({
      tournament: tournament({ status: "finished", entryFee: "10.00000000", prizePool: "10.00000000" }),
      standings,
      env: { prizeToStakeMinimum: 0.5 },
    });
    expect(r).toMatchObject({ action: "reject", code: "PRIZE_POOL_BELOW_MINIMUM" });
  });

  it("refuses to settle with no standings", () => {
    const r = settle({
      tournament: tournament({ status: "finished" }),
      standings: [],
      env: { prizeToStakeMinimum: 0 },
    });
    expect(r).toMatchObject({ action: "reject", code: "NO_STANDINGS" });
  });

  it("refuses a payout ladder that shares sum to zero", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["0", "0"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    expect(r).toMatchObject({ action: "reject", code: "INVALID_PAYOUT_LADDER" });
  });

  it("pays out to 8dp so a non-terminating share cannot strand dust in a NUMERIC(20,8)", () => {
    const r = settle({
      tournament: tournament({ status: "finished", prizePool: "100.00000000", payoutLadder: ["1", "1", "1"] }),
      standings,
      env: { prizeToStakeMinimum: 0 },
    });
    if (r.action !== "settle") throw new Error("expected settle");
    for (const p of r.payouts) expect(p.amount).toMatch(/^\d+\.\d{8}$/);
  });
});

describe("prize references", () => {
  it("does not collide for two players that collided under the old 32-bit digest", () => {
    // These two real uuids both hashed to "prize-tz2oh8". Under the old digest the second
    // player's prize was refused and re-refused forever, and a player winning two
    // colliding tournaments saw the second payout replayed: recorded paid, never sent.
    expect(prizeReference("weekly-2026-w12", "f77886aa-f05b-40a5-811e-128f1191e32d")).not.toBe(
      prizeReference("weekly-2026-w12", "98b3fdac-0999-4fec-a130-8611affaa38a"),
    );
  });

  it("is stable for the same tournament and player", () => {
    expect(prizeReference("c", "u1")).toBe(prizeReference("c", "u1"));
  });
  it("differs per player, so one player cannot replay another's prize", () => {
    expect(prizeReference("c", "u1")).not.toBe(prizeReference("c", "u2"));
  });
  it("differs per tournament", () => {
    expect(prizeReference("a", "u1")).not.toBe(prizeReference("b", "u1"));
  });
  it("does not collide across many players", () => {
    const keys = new Set(Array.from({ length: 3000 }, (_, i) => prizeReference("c", `u${i}`)));
    expect(keys.size).toBe(3000);
  });
});

describe("affordability, including the zero case", () => {
  /**
   * Regression guard. `checkMoney` rejects zero unless `allowZero` is passed, so
   * the affordability check was `if (bal.ok && ...)`: a player holding exactly
   * "0" failed the parse, `bal.ok` was false, and the gate was skipped for the
   * most common unaffordable case there is. The integration suite found it,
   * because a real wallet refused an entry the service had already admitted.
   */
  const t = (over: Partial<Tournament> = {}): Tournament => ({
    id: "t", code: "c", name: "C", entryFee: "10.00000000", prizePool: "0.00000000",
    maxEntries: 100, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(),
    status: "open", payoutLadder: ["1.0"], createdAt: new Date().toISOString(), ...over,
  });
  const env = { entryFeeCap: "100.00000000", maxEntries: 1000 };

  it("refuses a player holding exactly zero", () => {
    const out = evaluateEntry({
      tournament: t(), alreadyEntered: false, currentEntries: 0, fee: "10.00000000",
      env, balance: "0.00000000",
    });
    expect(out).toMatchObject({ action: "reject", code: "INSUFFICIENT_BALANCE" });
  });

  it("refuses a player holding less than the fee", () => {
    const out = evaluateEntry({
      tournament: t(), alreadyEntered: false, currentEntries: 0, fee: "10.00000000",
      env, balance: "9.99999999",
    });
    expect(out).toMatchObject({ action: "reject", code: "INSUFFICIENT_BALANCE" });
  });

  it("admits a player holding exactly the fee", () => {
    // the boundary must not over-block: the fee is payable at exactly the fee
    const out = evaluateEntry({
      tournament: t(), alreadyEntered: false, currentEntries: 0, fee: "10.00000000",
      env, balance: "10.00000000",
    });
    expect(out.action).toBe("admit");
  });

  it("still admits when the balance is unknown rather than zero", () => {
    // an unreachable balance lookup must not be read as "no money" and lock
    // everybody out; the wallet's debit is the backstop
    const out = evaluateEntry({
      tournament: t(), alreadyEntered: false, currentEntries: 0, fee: "10.00000000", env,
    });
    expect(out.action).toBe("admit");
  });
});
