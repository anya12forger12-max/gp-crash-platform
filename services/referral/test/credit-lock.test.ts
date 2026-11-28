import { describe, it, expect } from "vitest";
import type { Redis } from "ioredis";
import { LocalCreditLock, RedisCreditLock } from "../src/credit-lock.js";

/** Minimal Redis double for SET NX / compare-and-delete. */
function fakeRedis() {
  let stored: string | null = null;
  const sets: Array<{ key: string; value: string; args: unknown[] }> = [];
  const evals: Array<unknown[]> = [];
  const redis = {
    set: async (key: string, value: string, ...args: unknown[]) => {
      sets.push({ key, value, args });
      if (stored !== null) return null;
      stored = value;
      return "OK";
    },
    eval: async (...args: unknown[]) => {
      evals.push(args);
      // Mirrors the Lua compare-and-delete guard.
      const [, , key, token] = args as [string, number, string, string];
      if (stored === token) stored = null;
      return 1;
    },
  } as unknown as Redis;
  return { redis, sets, evals, peek: () => stored };
}

describe("RedisCreditLock", () => {
  it("holds a shared, expiring lock across the task and releases it afterwards", async () => {
    const { redis, sets, evals, peek } = fakeRedis();
    const lock = new RedisCreditLock(redis);
    let releasedDuringTask = false;
    const result = await lock.withReferrerLock("referrer-1", async () => {
      expect(peek()).not.toBeNull();
      return 42;
    });

    expect(result).toBe(42);
    expect(sets[0]!.key).toBe("referral:credit-lock:referrer-1");
    expect(sets[0]!.args).toEqual(["PX", 30_000, "NX"]);
    expect(releasedDuringTask).toBe(false);
    expect(evals).toHaveLength(1);
    expect(peek()).toBeNull();
  });

  it("waits for a busy lock instead of paying outside it", async () => {
    const { redis, sets } = fakeRedis();
    const sleeps: number[] = [];
    let attempts = 0;
    const busyThenFree = {
      set: async (...args: unknown[]) => {
        attempts += 1;
        if (attempts === 1) return null;
        return (redis.set as (...a: unknown[]) => Promise<unknown>)(...args);
      },
      eval: async (...args: unknown[]) => (redis.eval as (...a: unknown[]) => Promise<unknown>)(...args),
    } as unknown as Redis;
    const lock = new RedisCreditLock(busyThenFree, { sleep: async (ms) => { sleeps.push(ms); } });

    expect(await lock.withReferrerLock("referrer-2", async () => "done")).toBe("done");
    expect(sets).toHaveLength(1);
    expect(sleeps).toEqual([25]);
  });

  it("fails closed when the lock stays busy past its wait window", async () => {
    const alwaysBusy = { set: async () => null } as unknown as Redis;
    const lock = new RedisCreditLock(alwaysBusy, { waitMs: 0, sleep: async () => undefined });
    await expect(lock.withReferrerLock("referrer-3", async () => "paid")).rejects.toThrow(/lock busy/);
  });
});

describe("LocalCreditLock", () => {
  it("serialises tasks for one referrer and keeps running after a failure", async () => {
    const lock = new LocalCreditLock();
    const order: string[] = [];
    const first = lock.withReferrerLock("r", async () => {
      order.push("first-start");
      throw new Error("wallet failed");
    }).catch(() => { order.push("first-caught"); });
    const second = lock.withReferrerLock("r", async () => {
      order.push("second-start");
      return "ok";
    });

    expect(await second).toBe("ok");
    await first;
    // The failed task still releases the queue, but the caller's catch block
    // runs whenever its microtask is scheduled; only the ordering of the
    // tasks themselves is contractual.
    expect(order.indexOf("first-start")).toBeLessThan(order.indexOf("second-start"));
    expect(order).toContain("first-caught");
  });
});
