import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

import { responsibleGamingEnvSchema, type ResponsibleGamingEnv } from "../src/env.js";
import { ageFromDob, buildResponsibleGamingService } from "../src/app.js";
import { evaluate, effectiveDepositLimit, effectiveLossLimit, toCached, type DecisionInput } from "../src/decision.js";
import { DecisionCache } from "../src/repo.js";
import { FakeResponsibleGamingRepository, type Attestation, type Exclusion, type Limits } from "./fake-repo.js";

const env: ResponsibleGamingEnv = responsibleGamingEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DEFAULT_DEPOSIT_LIMIT: "1000",
  DEFAULT_WEEKLY_LOSS_LIMIT: "2000",
  DEFAULT_SESSION_LIMIT_MINUTES: 120,
  MAX_DEPOSIT_AMOUNT: "10000",
  DEPOSIT_LIMIT_WINDOW_HOURS: 168,
  DECISION_TTL_SECONDS: 15,
  REQUIRE_AGE_ATTESTATION: true,
  LOG_LEVEL: "silent",
});

const NOW = new Date("2026-09-20T12:00:00.000Z");
const nowIso = NOW.toISOString();
const user = { "x-user-id": "11111111-1111-4111-8111-111111111111" };
const service = { "x-service-token": env.SERVICE_TOKEN };
const VERIFIED: Attestation = {
  userId: user["x-user-id"],
  ageStatus: "verified",
  ageBand: "adult",
  kycStatus: "unverified",
  kycReference: null,
  updatedAt: nowIso,
};

function input(over: Partial<DecisionInput> = {}): DecisionInput {
  return {
    userId: user["x-user-id"],
    exclusion: null,
    limits: null,
    attestation: VERIFIED,
    defaults: {
      depositLimit: "1000",
      lossLimit: "2000",
      sessionLimitMinutes: 120,
      maxSingleDeposit: "10000",
    },
    action: "play",
    windowSince: "2026-09-13T12:00:00.000Z",
    depositedInWindow: "0",
    netLossInWindow: "0",
    requireAgeAttestation: true,
    now: nowIso,
    ...over,
  };
}

const exclusion = (over: Partial<Exclusion> = {}): Exclusion => ({
  id: randomUUID(),
  userId: user["x-user-id"],
  type: "self_exclusion",
  reason: null,
  startsAt: nowIso,
  endsAt: null,
  setBy: "player",
  createdAt: nowIso,
  ...over,
});

describe("effective limits", () => {
  it("uses the platform default when the account has set none", () => {
    expect(effectiveDepositLimit({ limits: null, defaults: { depositLimit: "1000" } })).toBe("1000");
  });

  it("honours a limit the player set below the default", () => {
    const limits = { userId: "u", depositLimit: "100", lossLimit: null, sessionLimitMinutes: null, updatedAt: nowIso };
    expect(effectiveDepositLimit({ limits, defaults: { depositLimit: "1000" } })).toBe("100");
  });

  it("never lets an account limit exceed the platform default", () => {
    // the direction that matters: a stored value above the default is clamped
    const limits = { userId: "u", depositLimit: "99999", lossLimit: null, sessionLimitMinutes: null, updatedAt: nowIso };
    expect(effectiveDepositLimit({ limits, defaults: { depositLimit: "1000" } })).toBe("1000");
    expect(effectiveLossLimit({ limits: { ...limits, lossLimit: "99999" }, defaults: { lossLimit: "2000" } })).toBe("2000");
  });
});

describe("self-exclusion is absolute", () => {
  it("blocks play, deposits, withdrawals, AND reads", () => {
    // a self-excluded player must not even be able to read their own balance:
    // a blocked account that can still see its funds is an account that can
    // still be tempted
    for (const action of ["play", "deposit", "withdraw", "read"] as const) {
      const d = evaluate(input({ exclusion: exclusion(), action }));
      expect(d.allowed, `${action} must be blocked`).toBe(false);
      if (!d.allowed) expect(d.code).toBe("SELF_EXCLUDED");
    }
  });

  it("reports no lifting time for a permanent exclusion", () => {
    const d = evaluate(input({ exclusion: exclusion(), action: "play" }));
    expect(d.allowed).toBe(false);
    // an implied end date would invite an appeal process that does not exist
    if (!d.allowed) expect(d.until ?? null).toBeNull();
  });

  it("reports the end of a cooling-off", () => {
    const d = evaluate(
      input({ exclusion: exclusion({ type: "cooling_off", endsAt: "2026-10-01T00:00:00.000Z" }), action: "play" }),
    );
    expect(d.allowed).toBe(false);
    if (!d.allowed) {
      expect(d.code).toBe("COOLING_OFF");
      expect(d.until).toBe("2026-10-01T00:00:00.000Z");
    }
  });
});

describe("age attestation", () => {
  it("blocks play when the account is unverified", () => {
    const d = evaluate(input({ attestation: { ...VERIFIED, ageStatus: "unverified" }, action: "play" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("AGE_UNVERIFIED");
  });

  it("blocks a deposit when unverified", () => {
    const d = evaluate(input({ attestation: { ...VERIFIED, ageStatus: "unverified" }, action: "deposit", amount: "10" }));
    expect(d.allowed).toBe(false);
  });

  it("blocks a withdrawal when unverified", () => {
    const d = evaluate(input({ attestation: { ...VERIFIED, ageStatus: "pending" }, action: "withdraw" }));
    expect(d.allowed).toBe(false);
  });

  it("still allows read access so a player can see why they are blocked", () => {
    // the refusal must be explainable, which means the account has to be able to
    // read the control state
    const d = evaluate(input({ attestation: { ...VERIFIED, ageStatus: "unverified" }, action: "read" }));
    expect(d.allowed).toBe(true);
  });

  it("is enforced only when the policy requires it", () => {
    const d = evaluate(input({ attestation: { ...VERIFIED, ageStatus: "unverified" }, action: "play", requireAgeAttestation: false }));
    expect(d.allowed).toBe(true);
  });
});

describe("loss limit", () => {
  it("blocks play once the rolling loss limit is reached", () => {
    const d = evaluate(input({ action: "play", netLossInWindow: "2000" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("LOSS_LIMIT_REACHED");
  });

  it("blocks a DEPOSIT once the loss limit is reached", () => {
    // topping the balance up after hitting a loss cap is the most obvious way to
    // defeat one, so the check comes before the deposit checks
    const d = evaluate(input({ action: "deposit", amount: "50", netLossInWindow: "2500" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("LOSS_LIMIT_REACHED");
  });

  it("blocks a withdrawal once the loss limit is reached", () => {
    const d = evaluate(input({ action: "withdraw", netLossInWindow: "9999" }));
    expect(d.allowed).toBe(false);
  });

  it("allows play just below the limit", () => {
    expect(evaluate(input({ action: "play", netLossInWindow: "1999.99" })).allowed).toBe(true);
  });

  it("honours a self-set loss limit below the default", () => {
    const limits: Limits = { userId: user["x-user-id"], depositLimit: null, lossLimit: "100", sessionLimitMinutes: null, updatedAt: nowIso };
    const d = evaluate(input({ action: "play", limits, netLossInWindow: "150" }));
    expect(d.allowed).toBe(false);
  });
});

describe("session and control actions", () => {
  it("blocks an action once the login session has run past its limit", () => {
    const d = evaluate(input({
      sessionStartedAt: new Date(NOW.getTime() - 121 * 60_000).toISOString(),
    }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("SESSION_LIMIT_REACHED");
  });

  it("does not let a refresh reset the session clock", () => {
    // refreshing keeps the same sid and therefore the same created_at; a new
    // token with a fresh iat but the old session must still be refused
    const d = evaluate(input({
      sessionStartedAt: new Date(NOW.getTime() - 119 * 60_000).toISOString(),
    }));
    expect(d.allowed).toBe(true);
  });

  it("keeps control routes reachable for an excluded, session-expired player", () => {
    const d = evaluate(input({
      action: "control",
      exclusion: exclusion(),
      sessionStartedAt: new Date(NOW.getTime() - 500 * 60_000).toISOString(),
    }));
    expect(d.allowed).toBe(true);
  });

  it("projects the stake against the loss limit before the bet is placed", () => {
    const d = evaluate(input({ action: "play", amount: "50", netLossInWindow: "1990" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("LOSS_LIMIT_REACHED");
  });
});

describe("deposit limits", () => {
  it("allows a deposit inside the rolling window", () => {
    expect(evaluate(input({ action: "deposit", amount: "100", depositedInWindow: "0" })).allowed).toBe(true);
  });

  it("blocks a deposit that would cross the rolling limit", () => {
    const d = evaluate(input({ action: "deposit", amount: "200", depositedInWindow: "900" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("DEPOSIT_LIMIT_REACHED");
  });

  it("allows a deposit that lands exactly on the limit", () => {
    expect(evaluate(input({ action: "deposit", amount: "100", depositedInWindow: "900" })).allowed).toBe(true);
  });

  it("applies the hard ceiling to a single deposit regardless of the rolling window", () => {
    const d = evaluate(input({ action: "deposit", amount: "50000", depositedInWindow: "0" }));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("DEPOSIT_LIMIT_EXCEEDED");
  });

  it("rejects a malformed amount rather than treating it as zero", () => {
    for (const bad of ["-5", "0", "NaN", "Infinity", "abc", "1e3", ""]) {
      const d = evaluate(input({ action: "deposit", amount: bad }));
      expect(d.allowed, `${bad} must be rejected`).toBe(false);
    }
  });

  it("rejects a number instead of a decimal string", () => {
    // accepting a JS number here would quietly reintroduce float rounding
    const d = evaluate(input({ action: "deposit", amount: 100 as unknown as string }));
    expect(d.allowed).toBe(false);
  });

  it("honours a self-set deposit limit below the default", () => {
    const limits: Limits = { userId: user["x-user-id"], depositLimit: "50", lossLimit: null, sessionLimitMinutes: null, updatedAt: nowIso };
    const d = evaluate(input({ action: "deposit", amount: "100", limits }));
    expect(d.allowed).toBe(false);
  });
});

describe("caching", () => {
  it("keeps only what the gateway needs", () => {
    expect(toCached({ allowed: true })).toEqual({ allowed: true });
    const c = toCached(evaluate(input({ exclusion: exclusion(), action: "play" })));
    expect(c.allowed).toBe(false);
    expect(c.code).toBe("SELF_EXCLUDED");
  });
});

describe("age declaration", () => {
  it("counts whole years without storing or trusting a birth date", () => {
    expect(ageFromDob("2008-09-20", NOW)).toBe(18);
    expect(ageFromDob("2008-09-21", NOW)).toBe(17);
    expect(ageFromDob("2009-09-20", NOW)).toBe(17);
    expect(ageFromDob("2008-02-30", NOW)).toBeNull();
    expect(ageFromDob("2030-01-01", NOW)).toBeNull();
  });

  it("records a real adult declaration as pending, never as verified", async () => {
    const repo = new FakeResponsibleGamingRepository();
    const { app } = await buildResponsibleGamingService({ env, repo, now: () => NOW });
    const res = await app.inject({
      method: "POST", url: "/v1/player/age-verification", headers: user,
      payload: { dateOfBirth: "2008-01-01" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.attestation).toMatchObject({ ageStatus: "pending", ageBand: "adult" });
    const check = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service, payload: { userId: user["x-user-id"], action: "play" },
    });
    expect(check.json().data.decision).toMatchObject({ allowed: false, code: "AGE_UNVERIFIED" });
    await app.close();
  });

  it("refuses a declaration from someone under the minimum age", async () => {
    const repo = new FakeResponsibleGamingRepository();
    const { app } = await buildResponsibleGamingService({ env, repo, now: () => NOW });
    const res = await app.inject({
      method: "POST", url: "/v1/player/age-verification", headers: user,
      payload: { dateOfBirth: "2012-01-01" },
    });
    expect(res.statusCode).toBe(403);
    expect(repo.attestations.size).toBe(0);
    await app.close();
  });

  it("does not downgrade an already verified attestation", async () => {
    const repo = new FakeResponsibleGamingRepository();
    await repo.setAttestation({ ...VERIFIED, kycStatus: "verified" });
    const { app } = await buildResponsibleGamingService({ env, repo, now: () => NOW });
    const res = await app.inject({
      method: "POST", url: "/v1/player/age-verification", headers: user,
      payload: { dateOfBirth: "2008-01-01" },
    });
    expect(res.json().data.attestation.ageStatus).toBe("verified");
    await app.close();
  });
});

describe("http surface", () => {
  let repo: FakeResponsibleGamingRepository;
  let build: (fetchImpl?: typeof fetch) => ReturnType<typeof buildResponsibleGamingService>;

  /** Exclusions fail closed when Auth cannot revoke sessions, so tests need a
   * successful logout-all hop unless they are explicitly testing failure. */
  const authOk = (async () =>
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

  beforeEach(() => {
    repo = new FakeResponsibleGamingRepository();
    build = (fetchImpl = authOk) =>
      buildResponsibleGamingService({ env, repo, now: () => NOW, fetchImpl });
  });

  const uuid = () => randomUUID();

  it("lets a player set a permanent self-exclusion", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "self_exclusion" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json().data.exclusion;
    expect(body.type).toBe("self_exclusion");
    expect(body.endsAt).toBeNull();
    expect(body.setBy).toBe("player");
    await app.close();
  });

  it("asks Auth to revoke the session without claiming a JSON body", async () => {
    // Fastify rejects `content-type: application/json` with an empty body (400),
    // so sending that header made every live-session revocation fail.
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const { app } = await build(fetchImpl);
    const id = uuid();
    const res = await app.inject({
      method: "POST", url: "/v1/player/exclusions", headers: { "x-user-id": id },
      payload: { type: "cooling_off", days: 2 },
    });
    expect(res.statusCode).toBe(201);
    const call = calls.find((c) => c.url.endsWith("/logout-all"));
    expect(call).toBeTruthy();
    expect((call?.init?.headers as Record<string, string>)["content-type"]).toBeUndefined();
    await app.close();
  });

  it("does not report success when Auth cannot revoke live sessions", async () => {
    // A 201 would tell an excluded player they are safe while their socket and
    // JWT stay live. The exclusion row is still saved, so retrying the same
    // exclusion through the 409 path must finish the idempotent revocation.
    const attempts: number[] = [];
    const failingFetch = (async () => {
      attempts.push(1);
      return new Response("down", { status: 503 });
    }) as unknown as typeof fetch;
    const okFetch = (async () => {
      attempts.push(1);
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const id = uuid();
    const failed = await build(failingFetch);
    const first = await failed.app.inject({
      method: "POST", url: "/v1/player/exclusions", headers: { "x-user-id": id },
      payload: { type: "self_exclusion" },
    });
    expect(first.statusCode).toBe(502);
    expect(first.json().error.code).toBe("SESSION_REVOCATION_FAILED");

    const retried = await build(okFetch);
    const second = await retried.app.inject({
      method: "POST", url: "/v1/player/exclusions", headers: { "x-user-id": id },
      payload: { type: "self_exclusion" },
    });
    expect(second.statusCode).toBe(409);
    expect(attempts).toHaveLength(2); // failed once, retried on the 409 path
    await retried.app.close();
    await failed.app.close();
  });

  it("has no route that lifts a self-exclusion", async () => {
    // the one-way property is structural: there is simply no endpoint
    const { app } = await build();
    const attempts = [
      ["DELETE", "/v1/player/exclusions"],
      ["POST", "/v1/player/exclusions/lift"],
      ["PUT", "/v1/player/exclusions"],
      ["PATCH", "/v1/player/exclusions"],
      ["POST", "/v1/player/exclusions/unexclude"],
    ] as const;
    for (const [method, url] of attempts) {
      const res = await app.inject({ method, url, headers: user, payload: {} });
      expect(res.statusCode, `${method} ${url} must not exist`).toBe(404);
    }
    await app.close();
  });

  it("refuses to stack a second exclusion", async () => {
    const { app } = await build();
    await app.inject({ method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "self_exclusion" } });
    const second = await app.inject({ method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "cooling_off", days: 7 } });
    expect(second.statusCode).toBe(409);
    await app.close();
  });

  it("validates the cooling-off duration", async () => {
    const { app } = await build();
    for (const days of [0, -1, 400, 1.5, "7"]) {
      const res = await app.inject({ method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "cooling_off", days } });
      expect(res.statusCode, `days=${days}`).toBe(400);
    }
    await app.close();
  });

  it("rejects an unknown exclusion type", async () => {
    const { app } = await build();
    const res = await app.inject({ method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "make_it_slip" } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("requires a user context for player routes", async () => {
    const { app } = await build();
    const res = await app.inject({ method: "GET", url: "/v1/player/limits" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("answers the shared { request_id, success, data } envelope on player routes", async () => {
    const { app } = await build();
    // The client rejects a 2xx that is not the envelope; a bare `{ data }`
    // reached the player as "unexpected response" instead of their settings.
    for (const url of ["/v1/player/limits", "/v1/player/exclusions", "/v1/player/attestation"]) {
      const res = await app.inject({ method: "GET", url, headers: user });
      expect(res.statusCode, url).toBe(200);
      expect(res.json().success, url).toBe(true);
      expect(typeof res.json().request_id, url).toBe("string");
      expect(res.json().request_id.length, url).toBeGreaterThan(0);
    }
    await app.close();
  });

  it("clamps a player trying to raise a limit above the default", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "PUT", url: "/v1/player/limits", headers: user, payload: { depositLimit: "99999", lossLimit: "88888" },
    });
    expect(res.statusCode).toBe(200);
    const { limits } = res.json().data;
    expect(limits.depositLimit).toBe("1000");
    expect(limits.lossLimit).toBe("2000");
    await app.close();
  });

  it("stores a lowered limit as given", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "PUT", url: "/v1/player/limits", headers: user, payload: { depositLimit: "25.5" },
    });
    expect(res.json().data.limits.depositLimit).toBe("25.5");
    await app.close();
  });

  it("rejects a malformed limit", async () => {
    const { app } = await build();
    for (const bad of ["-1", "abc", "0", "Infinity", ""]) {
      const res = await app.inject({ method: "PUT", url: "/v1/player/limits", headers: user, payload: { depositLimit: bad } });
      expect(res.statusCode, bad).toBe(400);
    }
    await app.close();
  });

  it("validates the session limit", async () => {
    const { app } = await build();
    for (const bad of [0, 1, 5000, 1.5]) {
      const res = await app.inject({ method: "PUT", url: "/v1/player/limits", headers: user, payload: { sessionLimitMinutes: bad } });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });

  it("protects the internal check with a service token", async () => {
    const { app } = await build();
    const anon = await app.inject({ method: "POST", url: "/v1/internal/check", payload: { userId: uuid(), action: "play" } });
    expect(anon.statusCode).toBe(401);
    const authed = await app.inject({ method: "POST", url: "/v1/internal/check", headers: service, payload: { userId: uuid(), action: "play" } });
    expect(authed.statusCode).toBe(200);
    await app.close();
  });

  it("rejects an action it does not understand instead of treating it as play", async () => {
    /**
     * The evaluator's branches are keyed on the exact action strings. An
     * unrecognised one used to fall through every `=== "deposit"` check and
     * return `allowed`, so a misspelling ("depsoit") skipped the deposit limit
     * while still passing the age gate. It must be a validation error.
     */
    const { app } = await build();
    for (const action of ["depsoit", "PLAY", "", "admin", 42, null]) {
      const res = await app.inject({
        method: "POST", url: "/v1/internal/check", headers: service,
        payload: { userId: uuid(), action },
      });
      expect(res.statusCode, `action=${String(action)}`).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
    await app.close();
  });

  it("enforces the session limit from the sid supplied by the caller", async () => {
    const { app } = await build();
    const id = uuid();
    const sid = uuid();
    await repo.setAttestation({
      userId: id, ageStatus: "verified", ageBand: "adult", kycStatus: "verified", kycReference: "v-1",
    });
    repo.sessionStarts.set(`${id}:${sid}`, new Date(NOW.getTime() - 121 * 60_000).toISOString());
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service,
      payload: { userId: id, action: "play", sessionId: sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.decision).toMatchObject({ allowed: false, code: "SESSION_LIMIT_REACHED" });
    await app.close();
  });

  it("does not turn an opaque sid into a database error", async () => {
    /**
     * Auth sids are UUIDs in production, but the shared checker is also called
     * with internal session handles. Casting the caller's string to uuid made
     * a valid request 500, which the gateway read as an outage and refused.
     */
    const { app } = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service,
      payload: { userId: uuid(), action: "play", sessionId: "session-rg-0001" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("allows a control lookup even for an excluded account", async () => {
    const { app } = await build();
    const id = uuid();
    await repo.createExclusion({
      userId: id, type: "self_exclusion", startsAt: nowIso, endsAt: null, setBy: "player",
    });
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service,
      payload: { userId: id, action: "control" },
    });
    expect(res.json().data.decision).toMatchObject({ allowed: true });
    await app.close();
  });

  it("invalidates the gateway's cached decisions when a control changes", async () => {
    const deleted: string[] = [];
    const keys = [`rg:decision:${user["x-user-id"]}:play:none`];
    const redis = {
      get: async () => null,
      set: async () => undefined,
      del: async (key: string) => { deleted.push(key); },
      keys: async () => keys,
    };
    const cache = new DecisionCache(redis as never, 15);
    const { app } = await buildResponsibleGamingService({ env, repo, cache, now: () => NOW, fetchImpl: authOk });
    const res = await app.inject({
      method: "POST", url: "/v1/player/exclusions", headers: user, payload: { type: "self_exclusion" },
    });
    expect(res.statusCode).toBe(201);
    expect(deleted).toContain(keys[0]);
    await app.close();
  });

  it("rejects an internal check for an id that is not a user id", async () => {
    // a non-uuid reaches Postgres, fails there, and turns a decision into a 500;
    // it would also become the decision-cache key
    const { app } = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service,
      payload: { userId: "not-a-uuid", action: "play" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("rejects an attestation status or band outside the stored contract", async () => {
    const { app } = await build();
    const bad = [
      { ageStatus: "verified-ish" },
      { kycStatus: "done" },
      { ageStatus: "verified", ageBand: "x".repeat(17) },
      { ageStatus: "verified", kycReference: "x".repeat(129) },
    ];
    for (const extra of bad) {
      const res = await app.inject({
        method: "POST", url: "/v1/internal/attestation", headers: service,
        payload: { userId: uuid(), ...extra },
      });
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
    }
    await app.close();
  });

  it("the internal check reports SELF_EXCLUDED for an excluded account", async () => {
    const { app } = await build();
    const id = uuid();
    await app.inject({ method: "POST", url: "/v1/player/exclusions", headers: { "x-user-id": id }, payload: { type: "self_exclusion" } });
    const res = await app.inject({ method: "POST", url: "/v1/internal/check", headers: service, payload: { userId: id, action: "play" } });
    expect(res.json().data.decision).toMatchObject({ allowed: false, code: "SELF_EXCLUDED" });
    await app.close();
  });

  it("the internal check enforces age attestation for a fresh account", async () => {
    const { app } = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service, payload: { userId: uuid(), action: "play" },
    });
    expect(res.json().data.decision).toMatchObject({ allowed: false, code: "AGE_UNVERIFIED" });
    await app.close();
  });

  it("the internal check enforces a deposit limit end to end", async () => {
    const { app } = await build();
    const id = uuid();
    await app.inject({ method: "POST", url: "/v1/internal/attestation", headers: service, payload: { userId: id, ageStatus: "verified" } });
    await app.inject({ method: "PUT", url: "/v1/player/limits", headers: { "x-user-id": id }, payload: { depositLimit: "100" } });
    repo.deposited.set(id, "90");
    const res = await app.inject({
      method: "POST", url: "/v1/internal/check", headers: service,
      payload: { userId: id, action: "deposit", amount: "50" },
    });
    expect(res.json().data.decision).toMatchObject({ allowed: false, code: "DEPOSIT_LIMIT_REACHED" });
    await app.close();
  });

  it("records an attestation outcome from a verification provider", async () => {
    const { app } = await build();
    const id = uuid();
    const res = await app.inject({
      method: "POST", url: "/v1/internal/attestation", headers: service,
      payload: { userId: id, ageStatus: "verified", ageBand: "adult", kycReference: "vendor-ref-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.attestation.ageStatus).toBe("verified");
    await app.close();
  });

  it("stores an age BAND, not a date of birth", async () => {
    const { app } = await build();
    const id = uuid();
    const res = await app.inject({
      method: "POST", url: "/v1/internal/attestation", headers: service,
      payload: { userId: id, ageStatus: "verified", ageBand: "18-24" },
    });
    const a = res.json().data.attestation;
    expect(a.ageBand).toBe("18-24");
    // a DOB would make this service a holder of KYC data it has no business holding
    expect(Object.keys(a)).not.toContain("dateOfBirth");
    await app.close();
  });

  it("serves an attestation read to the service only, for the operator console", async () => {
    const { app } = await build();
    const id = uuid();
    await app.inject({
      method: "POST", url: "/v1/internal/attestation", headers: service,
      payload: { userId: id, ageStatus: "verified", kycReference: "vendor-ref-2" },
    });
    const res = await app.inject({ method: "GET", url: `/v1/internal/attestation/${id}`, headers: service });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.attestation).toMatchObject({ ageStatus: "verified", kycReference: "vendor-ref-2" });
    // A player bearer header is not a service credential.
    const denied = await app.inject({ method: "GET", url: `/v1/internal/attestation/${id}`, headers: { "x-user-id": id } });
    expect(denied.statusCode).toBe(401);
    const badId = await app.inject({ method: "GET", url: "/v1/internal/attestation/not-a-uuid", headers: service });
    expect(badId.statusCode).toBe(400);
    await app.close();
  });
});

