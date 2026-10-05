import { describe, it, expect } from "vitest";
import { ConnectionEventBudget } from "../src/realtime.js";

/**
 * The per-connection event budget, proven against a clock the test controls.
 *
 * Why it exists: the gateway rate-limits *connections* per IP at the handshake, which
 * bounds how many sockets can exist but not what one socket does afterwards. Every
 * `bet:place`, `bet:cashout` and `bet:cancel` drives a full round trip to the game
 * service, including database reads and a wallet call, so one permitted connection could
 * otherwise generate unbounded internal request rate.
 *
 * The clock is injected so the window boundary is asserted rather than slept through,
 * and so the slightly bursty fixed-window behaviour is pinned deliberately instead of
 * being discovered later.
 */
function clock(start = 1_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("the per-connection event budget", () => {
  it("allows events up to the ceiling and refuses the next one", () => {
    const c = clock();
    const budget = new ConnectionEventBudget(3, 10_000, c.now);
    expect([budget.take(), budget.take(), budget.take()]).toEqual([true, true, true]);
    expect(budget.take()).toBe(false);
  });

  it("refuses everything for the rest of the window once exhausted", () => {
    const c = clock();
    const budget = new ConnectionEventBudget(2, 10_000, c.now);
    budget.take();
    budget.take();
    expect(budget.take()).toBe(false);
    // still refusing, not slowly leaking through
    expect(budget.take()).toBe(false);
    expect(budget.used).toBe(4);
  });

  it("starts a fresh allowance once the window rolls", () => {
    const c = clock();
    const budget = new ConnectionEventBudget(2, 10_000, c.now);
    budget.take();
    budget.take();
    expect(budget.take()).toBe(false);

    c.advance(10_000);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
  });

  it("does not reset early when the window has only partly elapsed", () => {
    const c = clock();
    const budget = new ConnectionEventBudget(1, 10_000, c.now);
    expect(budget.take()).toBe(true);
    c.advance(9_999);
    // one millisecond short: the budget is still spent
    expect(budget.take()).toBe(false);
    c.advance(1);
    expect(budget.take()).toBe(true);
  });

  it("counts each budget independently, so one abusive socket cannot starve another", () => {
    const c = clock();
    const a = new ConnectionEventBudget(2, 10_000, c.now);
    const b = new ConnectionEventBudget(2, 10_000, c.now);
    a.take();
    a.take();
    expect(a.take()).toBe(false);
    // a separate connection, with its own allowance
    expect(b.take()).toBe(true);
  });

  it("is bursty at the window boundary, and that is the accepted trade", () => {
    // A token bucket would smooth this, at the cost of more moving parts than an abuse
    // ceiling needs. Pinned so the boundary behaviour is a decision, not a surprise.
    const c = clock();
    const budget = new ConnectionEventBudget(5, 1_000, c.now);
    for (let i = 0; i < 5; i++) budget.take();
    expect(budget.take()).toBe(false);
    c.advance(1_000);
    // a fresh window's full allowance is immediately available
    for (let i = 0; i < 5; i++) expect(budget.take()).toBe(true);
  });
});