import { describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";

import { checkRateLimit } from "../src/ratelimit.js";

function redisWithEval(result: unknown): { redis: Redis; evalMock: ReturnType<typeof vi.fn> } {
  const evalMock = vi.fn(async () => result);
  return { redis: { eval: evalMock } as unknown as Redis, evalMock };
}

describe("checkRateLimit", () => {
  it("claims + counts + sets/repairs expiry in one atomic Redis script", async () => {
    const { redis, evalMock } = redisWithEval([1, 5000]);
    const decision = await checkRateLimit(redis, "user-1", "203.0.113.4", 10, 5000, "api");

    expect(decision).toEqual({ allowed: true, retryAfterMs: 0 });
    expect(evalMock).toHaveBeenCalledTimes(1);
    const [script, numberOfKeys, key, windowMs] = evalMock.mock.calls[0]!;
    expect(script).toContain('local count = redis.call("INCR", KEYS[1])');
    expect(script).toContain('local ttl = redis.call("PTTL", KEYS[1])');
    expect(script).toContain("if count == 1 or ttl < 1 then");
    expect(script).toContain('redis.call("PEXPIRE", KEYS[1], ARGV[1])');
    expect(script).toContain("return { count, ttl }");
    expect(numberOfKeys).toBe(1);
    expect(key).toBe("ratelimit:api:user-1:203.0.113.4");
    expect(windowMs).toBe("5000");
  });

  it("returns accurate retry-after for requests over the window budget", async () => {
    const { redis } = redisWithEval([11, 1234]);
    await expect(checkRateLimit(redis, null, "203.0.113.4", 10, 5000)).resolves.toEqual({
      allowed: false,
      retryAfterMs: 1234,
    });
  });

  it("fails closed on Redis errors", async () => {
    const redis = { eval: vi.fn(async () => { throw new Error("redis down"); }) } as unknown as Redis;
    await expect(checkRateLimit(redis, null, "203.0.113.4", 10, 5000)).resolves.toEqual({
      allowed: false,
      retryAfterMs: 5000,
    });
  });
});
