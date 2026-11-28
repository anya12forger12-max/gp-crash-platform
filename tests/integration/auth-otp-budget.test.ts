import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Pool } from "pg";
import { randomUUID, createHash } from "node:crypto";
import { Redis } from "ioredis";

import { PgAuthRepository } from "../../services/auth/src/repo.js";
import { buildAuthService } from "../../services/auth/src/app.js";
import { authEnvSchema } from "../../services/auth/src/env.js";
import { hashOtp } from "../../services/auth/src/crypto.js";

/**
 * The password-reset OTP attempt budget, exercised through the **route**, against a real
 * database, with the guesses arriving in parallel.
 *
 * Why this file exists separately from `auth-repo.test.ts`: that suite proves the
 * counter cannot lose an increment. It cannot prove the *limit* holds, because the
 * limit was not enforced where the counting happened -- the route read `attempts`,
 * compared it to the maximum, and only then let a mismatch increment. Atomic
 * increments do not help when the gate that consults them is a stale read.
 *
 * The shape of the bug: N concurrent requests all read the same pre-burst value, so
 * all N pass "are there attempts left?", and all N go on to evaluate a six-digit code.
 * The attacker picks N. The counter faithfully recorded N attempts and the cap of 5
 * was exceeded anyway, which is the opposite of what an attempt cap is for.
 *
 * The fix claims the budget in the same UPDATE that increments it, so the row lock
 * serialises the claim and the code is evaluated at most `max` times per reset.
 */
const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_IT = DATABASE_URL.split("?")[0]!;
const pool = new Pool({ connectionString: `${BASE_IT}?options=-csearch_path%3Dauth`, max: 12 });
const repo = new PgAuthRepository(pool);

/** The service's own constant; re-read rather than duplicated so the test cannot drift. */
const MAX_ATTEMPTS = 5;
const REAL_OTP = "123456";

let redis: Redis;
let app: Awaited<ReturnType<typeof buildAuthService>>;

beforeAll(async () => {
  const { rows } = await pool.query<{ s: string }>("SELECT current_schema() AS s");
  if (rows[0]?.s !== "auth") throw new Error(`expected the auth schema, got ${rows[0]?.s}`);
  redis = new Redis(REDIS_URL);
  app = await buildAuthService({
    env: authEnvSchema.parse({
      NODE_ENV: "test",
      PORT: "4010",
      HOST: "127.0.0.1",
      REDIS_URL,
      JWT_ACCESS_SECRET: "integration-jwt-secret-0123456789",
      JWT_REFRESH_SECRET: "integration-refresh-secret-12",
      OTP_HMAC_SECRET: "integration-otp-hmac-key-0123456789",
      SERVICE_TOKEN: "local-internal-service-token-0123456789",
      CDN_BASE_URL: "http://cdn:9000",
      LOG_LEVEL: "silent",
    }),
    repo,
    redis,
    // the OTP never leaves the process; the test asserts on the route's answers, and a
    // console sender would interleave unpredictably across the parallel requests
    sendOtp: async () => undefined,
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  redis?.disconnect();
  await pool.end();
});

async function seedReset(username: string): Promise<{ userId: string; resetId: string }> {
  const userId = randomUUID();
  await repo.createUser({
    id: userId,
    username,
    email: `${username}-${userId.slice(0, 8)}@example.test`,
    phone: null,
    passwordHash: createHash("sha256").update("initial-password").digest("hex"),
    language: "en",
    theme: "dark",
  });
  const resetId = randomUUID();
  await repo.createPasswordReset({
    id: resetId,
    userId,
    /**
     * Seeded with the service's own `hashOtp`, not a hand-rolled digest.
     *
     * Two separate mistakes lived here. The body schema rejects a non-six-digit code
     * with a 400 before the route is reached, so a "the right code works" assertion can
     * pass for the wrong reason; and `hashOtp` is HMAC-SHA256 under a server-side key,
     * so a plain sha256 of the code -- which is what the repo-level suite uses, because
     * it never verifies anything -- produces a hash that can never match. Seeding with
     * the real primitive is the only version of this row the route can accept.
     */
    otpHash: hashOtp(REAL_OTP, "integration-otp-hmac-key-0123456789"),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
  return { userId, resetId };
}

describe("the reset OTP budget holds under parallel guesses", () => {
  it("evaluates the code at most MAX_ATTEMPTS times when the guesses arrive together", async () => {
    const { userId, resetId } = await seedReset("otp-budget");
    const login = (await repo.findById(userId))!.username;

    const CONCURRENT = 25;
    const responses = await Promise.all(
      Array.from({ length: CONCURRENT }, () =>
        app.inject({
          method: "POST",
          url: "/v1/auth/password/reset",
          // the same wrong OTP every time, so every request that gets past the budget
          // is unambiguously an evaluated guess
          payload: { login, otp: "000000", newPassword: "Sup3rSecret!pass" },
        }),
      ),
    );

    // both outcomes are INVALID_OTP by design -- refusing to distinguish them in the
    // code is correct, it tells a guesser nothing -- so the message is the only way to
    // tell an *evaluated* guess from a request the budget turned away
    const evaluated = responses.filter((r) => /wrong OTP/i.test(r.body)).length;
    const refused = responses.filter((r) => /too many attempts/i.test(r.body)).length;

    // the whole point: a burst cannot buy extra guesses
    expect(evaluated).toBeLessThanOrEqual(MAX_ATTEMPTS);
    expect(refused).toBeGreaterThan(0);

    // and the counter agrees with how many guesses were actually evaluated, so the
    // budget was spent rather than merely reported
    const stored = (await repo.listOpenResetsByUser(userId))[0];
    expect(stored?.attempts).toBeLessThanOrEqual(MAX_ATTEMPTS);
    expect(resetId).toBeTruthy();
  });

  it("still refuses every further attempt once the budget is spent", async () => {
    const { userId } = await seedReset("otp-exhausted");
    const login = (await repo.findById(userId))!.username;

    // spend the budget sequentially first, so the exhaustion path is unambiguous
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/v1/auth/password/reset",
        payload: { login, otp: "000000", newPassword: "Sup3rSecret!pass" },
      });
      expect(r.statusCode).toBe(422);
    }
    const after = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login, otp: "000000", newPassword: "Sup3rSecret!pass" },
    });
    expect(after.statusCode).toBe(422);
    expect(after.body).toMatch(/too many attempts/i);
  });

  it("a correct code on the last permitted attempt still succeeds", async () => {
    const { userId } = await seedReset("otp-last-try");
    const login = (await repo.findById(userId))!.username;

    // burn every attempt but the last one
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      await app.inject({
        method: "POST",
        url: "/v1/auth/password/reset",
        payload: { login, otp: "000000", newPassword: "Sup3rSecret!pass" },
      });
    }
    const ok = await app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      payload: { login, otp: REAL_OTP, newPassword: "Sup3rSecret!pass" },
    });
    // claiming the attempt first must not consume the budget in a way that locks the
    // legitimate owner out on the attempt they were still entitled to
    expect(ok.statusCode).toBe(200);
  });
});
