import { it, expect } from "vitest";
import Redis from "ioredis-mock";
import { checkRateLimit } from "../src/ratelimit.js";

it("rate limiter: 3 requests against max 2 – third blocked", async () => {
  const redis = new Redis();
  const r1 = await checkRateLimit(redis, "user-123", "1.1.1.1", 2, 60_000);
  const r2 = await checkRateLimit(redis, "user-123", "1.1.1.1", 2, 60_000);
  const r3 = await checkRateLimit(redis, "user-123", "1.1.1.1", 2, 60_000);
  console.log("R1", r1, "R2", r2, "R3", r3);
  expect(r1.allowed).toBe(true);
  expect(r2.allowed).toBe(true);
  expect(r3.allowed).toBe(false);
  const ttl = await redis.pttl("ratelimit:user-123");
  console.log("TTL", ttl);
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(60_000);
});

it("rate limiter: fails closed when Redis is down", async () => {
  const redis = new Redis();
  // The limiter runs INCR + first-hit PEXPIRE + PTTL inside one Lua script, so
  // the outage has to make `eval` reject. Stubbing `incr` used to pass when the
  // limiter called it directly; now it never runs and ioredis-mock answers the
  // script with a real TTL (e.g. 59980), making the test assert the wrong path.
  redis.eval = () => {
    throw new Error("ECONNREFUSED");
  };
  const decision = await checkRateLimit(redis, "user-123", "1.1.1.1", 2, 60_000);
  expect(decision.allowed).toBe(false);
  expect(decision.retryAfterMs).toBe(60_000);
});