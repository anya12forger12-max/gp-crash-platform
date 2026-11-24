import { describe, it, expect, vi } from "vitest";
import Redis from "ioredis-mock";

import { checkResponsibleGaming, classify } from "../src/responsible-gaming.js";
import { buildGateway } from "../src/app.js";
import { gatewayEnvSchema } from "../src/env.js";
import jwt from "jsonwebtoken";

/**
 * The enforcement point itself.
 *
 * The 57 existing gateway tests stub this out, so nothing else in the suite proves
 * it works. These tests are therefore the ONLY thing standing between the gateway
 * and an unverified or self-excluded player, and they are deliberately written to
 * test the real implementation rather than a mock of it.
 */

const SECRET = "gateway-access-secret-0123456789";
const sidFor = (sub: string) => `session-${sub}`;
const token = (sub: string) =>
  jwt.sign({ sub, role: "player", sid: sidFor(sub), type: "access" }, SECRET, {
    algorithm: "HS256",
    issuer: "gp-auth",
    expiresIn: 3600,
  });

let seq = 0;
/** a fresh redis and a fresh account per test: the decision cache is keyed by userId */
const fresh = () => {
  const redis = new Redis();
  const userId = `test-user-${++seq}`;
  void redis.set(`session:${sidFor(userId)}`, userId);
  return {
    redis: redis as never,
    serviceToken: "0123456789abcdef0123456789",
    userId,
    method: "GET",
    path: "/v1/wallet/balance",
  };
};

const base = fresh();

describe("classify", () => {
  it("maps a read route to read", () => {
    expect(classify("GET", "/v1/wallet/balance")).toBe("read");
  });

  it("maps a bet route to play", () => {
    expect(classify("POST", "/v1/game/bets")).toBe("play");
  });

  it("maps a payment create to deposit", () => {
    expect(classify("POST", "/v1/payments/deposits")).toBe("deposit");
  });

  /**
   * The routes below were read out of the services' own route tables, not invented here,
   * because that is exactly how the previous version of this classifier went wrong: it
   * matched `/v1/game/` and `/v1/bets`, and the gateway routes neither.
   */
  it("classifies the real instant-bet route as play, not read", () => {
    // `POST /v1/games/instant/:code/bets` in services/game/src/app.ts -- real money
    expect(classify("POST", "/v1/games/instant/slot/bets")).toBe("play");
    expect(classify("POST", "/v1/games/instant/dice/bets")).toBe("play");
  });

  it("keeps reads under the games prefix as reads", () => {
    // reading the current round must not be charged against a wagering limit
    expect(classify("GET", "/v1/games/crash/current")).toBe("read");
    expect(classify("GET", "/v1/games")).toBe("read");
  });

  it("never classifies a mutating games request as a read", () => {
    /**
     * The shape of the bypass: the responsible-gaming service applies wagering limits by
     * action, so a request classified `read` is checked for nothing that protects the
     * player. A new money route under `games` must not be able to appear as a read, which
     * is why the rule is "non-GET under games is play" rather than a list of bet paths.
     */
    const mutations = [
      "/v1/games/crash/bets",
      "/v1/games/instant/slot/bets",
      "/v1/games/fairness/client-seed",
      "/v1/games/fairness/rotate",
      "/v1/games/anything-new",
    ];
    for (const path of mutations) {
      expect(classify("POST", path), `${path} must not be a read`).not.toBe("read");
      expect(classify("DELETE", path), `${path} must not be a read`).not.toBe("read");
    }
  });

  it("maps a withdrawal to withdraw", () => {
    expect(classify("POST", "/v1/payments/withdrawals")).toBe("withdraw");
  });

  it("always permits the control-state routes, so a refusal can be explained", () => {
    // a player who cannot read why they are blocked will try to work around it.
    // These are the paths the service actually serves and the web client calls;
    // an /v1/rg/* alias here was dead while /v1/player/* 404'd at the gateway.
    for (const p of ["/v1/player/exclusions", "/v1/player/limits", "/v1/player/attestation", "/v1/auth/me"]) {
      expect(classify("GET", p)).toBe("read");
    }
  });

  it("defaults an unclassified route to read, not to money", () => {
    expect(classify("POST", "/v1/something/new")).toBe("read");
  });
});

describe("enforcement decisions", () => {
  const respond = (decision: unknown, status = 200) =>
    vi.fn(async () =>
      new Response(JSON.stringify({ data: { decision } }), { status }),
    ) as unknown as typeof fetch;

  it("allows a request the control permits", async () => {
    const d = await checkResponsibleGaming({ ...fresh(), url: "http://rg", fetchImpl: respond({ allowed: true }) });
    expect(d.allowed).toBe(true);
  });

  it("blocks a self-excluded player", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: respond({ allowed: false, code: "SELF_EXCLUDED" }),
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("SELF_EXCLUDED");
    // and the message is one a player can be told, not a raw code
    expect(d.message).toMatch(/self-excluded/i);
  });

  it("blocks an unverified account", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg", method: "POST", path: "/v1/game/bets",
      fetchImpl: respond({ allowed: false, code: "AGE_UNVERIFIED" }),
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("AGE_UNVERIFIED");
  });

  it("carries the lifting time for a cooling-off", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: respond({ allowed: false, code: "COOLING_OFF", until: "2026-10-01T00:00:00Z" }),
    });
    expect(d.until).toBe("2026-10-01T00:00:00Z");
  });
});

describe("fail closed", () => {
  // The single most important property here. A dependency outage that silently
  // disables every player-protection control is the failure mode that matters
  // most, so each of these must REFUSE.
  it("refuses when no responsible-gaming service is configured", async () => {
    const d = await checkResponsibleGaming({ ...fresh(), url: undefined, fetchImpl: (async () => new Response("{}")) as never });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("RG_UNAVAILABLE");
  });

  it("refuses when the service is unreachable", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as never,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("RG_UNAVAILABLE");
  });

  it("refuses when the service errors", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: (async () => new Response("boom", { status: 500 })) as never,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("RG_UNAVAILABLE");
  });

  it("refuses when the service returns an unparseable body", async () => {
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: (async () => new Response("not json", { status: 200 })) as never,
    });
    // no decision means no permission
    expect(d.allowed).toBe(false);
  });

  it("refuses a 200 that carries no decision", async () => {
    /**
     * Absence of a refusal is not an allow. A JSON 200 without `data.decision`
     * used to default to `{ allowed: true }`, so an empty body from a proxy or a
     * changed response shape switched the control off for every caller.
     */
    for (const body of [
      "{}",
      JSON.stringify({ data: {} }),
      JSON.stringify({ data: { decision: null } }),
    ]) {
      const d = await checkResponsibleGaming({
        ...fresh(), url: "http://rg",
        fetchImpl: (async () => new Response(body, { status: 200 })) as never,
      });
      expect(d.allowed, body).toBe(false);
      expect(d.code).toBe("RG_UNAVAILABLE");
    }
  });

  it("refuses a decision whose allowed flag is not a real boolean", async () => {
    // the string "false" is truthy, so a shape check -- not a cast -- decides
    const d = await checkResponsibleGaming({
      ...fresh(), url: "http://rg",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: { decision: { allowed: "false" } } }), { status: 200 })) as never,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("RG_UNAVAILABLE");
  });
});

describe("caching", () => {
  it("caches a denial so a hot excluded account is not re-checked per request", async () => {
    const redis = new Redis();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ data: { decision: { allowed: false, code: "SELF_EXCLUDED" } } }), { status: 200 }),
    ) as unknown as typeof fetch;

    // one account for all five: the cache is keyed by userId, so a fresh account
    // per call is five different keys and five upstream calls, which is correct
    const account = fresh();
    for (let i = 0; i < 5; i++) {
      const d = await checkResponsibleGaming({ ...account, redis: redis as never, url: "http://rg", fetchImpl });
      expect(d.allowed).toBe(false);
    }
    // five requests, one upstream call
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("still serves an allowed request from cache when redis is briefly down", async () => {
    const brokenRedis = {
      get: async () => { throw new Error("redis down"); },
      set: async () => { throw new Error("redis down"); },
    };
    const d = await checkResponsibleGaming({
      ...base, redis: brokenRedis as never, url: "http://rg",
      fetchImpl: (async () => new Response(JSON.stringify({ data: { decision: { allowed: true } } }))) as never,
    });
    // a cache outage must not become a denial
    expect(d.allowed).toBe(true);
  });
});

describe("end to end through the gateway", () => {
  const build = async (
    rg: unknown,
    proxy: (url: string, init: RequestInit) => Promise<{ status: number; headers: Headers; body: string }> =
      async () => ({ status: 200, headers: new Headers(), body: "{}" }),
  ) => {
    const env = gatewayEnvSchema.parse({
      NODE_ENV: "test",
      JWT_ACCESS_SECRET: SECRET,
      ADMIN_JWT_SECRET: "admin-secret-0123456789abcdef",
      SERVICE_TOKEN: "0123456789abcdef0123456789",
      JWT_REFRESH_SECRET: "gateway-refresh-secret-0123456789",
      REDIS_URL: "redis://localhost:6379",
      RESPONSIBLE_GAMING_URL: "http://rg",
      // the route table only proxies a prefix whose upstream is configured, so an
      // unset URL 404s before any enforcement runs
      AUTH_URL: "http://auth",
      WALLET_URL: "http://wallet",
      GAME_URL: "http://game",
      HISTORY_URL: "http://history",
      PAYMENT_URL: "http://payment",
      VIP_URL: "http://vip",
      REFERRAL_URL: "http://referral",
      OTA_URL: "http://ota",
      ADMIN_RISK_URL: "http://admin-risk",
      CORS_ORIGIN: "http://localhost:5173",
      LOG_LEVEL: "silent",
    });
    const redis = new Redis();
    for (const user of ["player-1", "referral-claim-user", "vip-claim-user"]) {
      void redis.set(`session:${sidFor(user)}`, user);
    }
    return buildGateway({
      env,
      redis: redis as never,
      proxy,
      responsibleGaming: rg as never,
    });
  };

  const auth = { authorization: `Bearer ${token("player-1")}` };

  it("refuses a bet from a self-excluded player before it reaches the game service", async () => {
    let gameReached = false;
    const app = await build(async () => ({ allowed: false, code: "SELF_EXCLUDED", message: "self-excluded" }));
    // rebuild with a proxy that records whether it was called
    await app.close();
    const env = gatewayEnvSchema.parse({
      NODE_ENV: "test", JWT_ACCESS_SECRET: SECRET,
      ADMIN_JWT_SECRET: "admin-secret-0123456789abcdef",
      SERVICE_TOKEN: "0123456789abcdef0123456789",
      JWT_REFRESH_SECRET: "gateway-refresh-secret-0123456789",
      REDIS_URL: "redis://localhost:6379", RESPONSIBLE_GAMING_URL: "http://rg",
      AUTH_URL: "http://auth", WALLET_URL: "http://wallet", GAME_URL: "http://game",
      HISTORY_URL: "http://history", PAYMENT_URL: "http://payment", VIP_URL: "http://vip",
      REFERRAL_URL: "http://referral", OTA_URL: "http://ota", ADMIN_RISK_URL: "http://admin-risk",
      CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
    });
    const redis2 = new Redis();
    void redis2.set(`session:${sidFor("player-1")}`, "player-1");
    const app2 = await buildGateway({
      env, redis: redis2 as never,
      proxy: async () => { gameReached = true; return { status: 200, headers: new Headers(), body: "{}" }; },
      responsibleGaming: (async () => ({ allowed: false, code: "SELF_EXCLUDED" })) as never,
    });
    const res = await app2.inject({ method: "POST", url: "/v1/game/bets", headers: auth });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("SELF_EXCLUDED");
    // the decisive assertion: the upstream was never called
    expect(gameReached).toBe(false);
    await app2.close();
  });

  it("blocks wallet-crediting claims before they reach their services", async () => {
    let upstreamReached = 0;
    const sentActions: string[] = [];
    const app = await build(
      ((opts: Parameters<typeof checkResponsibleGaming>[0]) =>
        checkResponsibleGaming({
          ...opts,
          fetchImpl: (async (_url: string, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as { action: string };
            sentActions.push(body.action);
            return new Response(
              JSON.stringify({ data: { decision: { allowed: false, code: "AGE_UNVERIFIED" } } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as never,
        })) as never,
      (async () => {
        upstreamReached += 1;
        return { status: 200, headers: new Headers(), body: "{}" };
      }),
    );

    // Different users: denials are cached per user, which would otherwise make
    // the second request pass on the first route's cached refusal.
    const claims = [
      { url: "/v1/referral/claim", headers: { authorization: `Bearer ${token("referral-claim-user")}` } },
      { url: "/v1/vip/rakeback/claim", headers: { authorization: `Bearer ${token("vip-claim-user")}` } },
    ];
    for (const { url, headers } of claims) {
      const res = await app.inject({ method: "POST", url, headers });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("AGE_UNVERIFIED");
    }
    expect(sentActions).toEqual(["play", "play"]);
    expect(upstreamReached).toBe(0);
    await app.close();
  });

  it("lets a permitted request through", async () => {
    const app = await build(async () => ({ allowed: true }));
    const res = await app.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});

describe("classify covers the routes added after the first pass", () => {
  /**
   * These two fell through to the "read" default when the rewards and
   * tournaments services were given routes. "read" is the least restrictive
   * action, so a player who was already over their loss limit could still take
   * a tournament entry -- which debits a fee -- and could still claim rewards,
   * which are an incentive to keep playing. Both are exactly what the
   * responsible-gaming service is meant to close off.
   */
  it("treats taking a tournament entry as play, because it debits a fee", () => {
    expect(classify("POST", "/v1/tournaments/winter-cup/enter")).toBe("play");
    expect(classify("POST", "/v1/tournaments/ab-1/enter")).toBe("play");
  });

  it("treats claiming a reward as play, because it is an incentive to keep playing", () => {
    expect(classify("POST", "/v1/rewards/claim")).toBe("play");
  });

  it("still lets an excluded player read the catalogue and the standings", () => {
    // excluding someone from *looking* at what they could have won is not a
    // player-protection measure, it is just obstruction
    expect(classify("GET", "/v1/tournaments")).toBe("read");
    expect(classify("GET", "/v1/tournaments/winter-cup")).toBe("read");
    expect(classify("GET", "/v1/tournaments/winter-cup/standings")).toBe("read");
    expect(classify("GET", "/v1/rewards")).toBe("read");
    expect(classify("GET", "/v1/rewards/progress")).toBe("read");
  });

  it("does not classify a path that merely contains 'enter' as an entry", () => {
    // the match is anchored: a slug like "re-enter" or a nested path must not
    // accidentally be treated as taking a seat
    expect(classify("GET", "/v1/tournaments/winter-cup/enterprises")).toBe("read");
    expect(classify("GET", "/v1/tournaments/enter/winter-cup")).toBe("read");
  });
});
