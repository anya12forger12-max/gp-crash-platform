import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { checkRateLimit, RATELIMIT_PREFIX } from "../src/ratelimit";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

async function redisReachable(url: string): Promise<boolean> {
  const probe = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    retryStrategy: () => null,
    lazyConnect: true,
  });
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const redisAvailable = await redisReachable(REDIS_URL);
let realRedis: Redis | undefined;

afterEach(async () => {
  await realRedis?.quit();
  realRedis = undefined;
});

describe("checkRateLimit", () => {
  it("performs INCR, first-hit expiry and TTL lookup in one Lua script", async () => {
    const calls: string[] = [];
    const fake = {
      eval: async () => {
        calls.push("eval");
        return [1, 1000];
      },
    } as unknown as Redis;
    const decision = await checkRateLimit(fake, "u1", "127.0.0.1", 2, 1000, "unit");
    expect(decision).toEqual({ allowed: true, retryAfterMs: 0 });
    // no separate incr/pexpire/pttl round trips -> no crash window without a TTL
    expect(calls).toEqual(["eval"]);
  });

  it("fails closed when Redis is unavailable", async () => {
    const broken = { eval: async () => { throw new Error("down"); } } as unknown as Redis;
    expect(await checkRateLimit(broken, "u1", "127.0.0.1", 2, 1000)).toEqual({
      allowed: false,
      retryAfterMs: 1000,
    });
  });

  (redisAvailable ? it : it.skip)("sets a real TTL on the first hit and denies after the limit", async () => {
    const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
    realRedis = redis;
    // checkRateLimit adds RATELIMIT_PREFIX itself, so pass the bare id here.
    // Passing a prefixed key used to probe a *different* key with pttl (-2)
    // whenever Redis was actually available; the test only passed while it
    // was skipped.
    const id = `lua-test:${randomUUID()}`;
    const storedKey = `${RATELIMIT_PREFIX}${id}`;
    try {
      expect(await checkRateLimit(redis, id, "127.0.0.1", 2, 2000)).toEqual({ allowed: true, retryAfterMs: 0 });
      const ttl = await redis.pttl(storedKey);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(2000);

      expect((await checkRateLimit(redis, id, "127.0.0.1", 2, 2000)).allowed).toBe(true);
      const denied = await checkRateLimit(redis, id, "127.0.0.1", 2, 2000);
      expect(denied.allowed).toBe(false);
      expect(denied.retryAfterMs).toBeGreaterThan(0);
      expect(denied.retryAfterMs).toBeLessThanOrEqual(2000);
    } finally {
      await redis.del(storedKey);
    }
  });
});
