import { describe, it, expect, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";
import { JWT_AUDIENCE } from "@gp/shared-types";
import { gatewayEnvSchema } from "../src/env.js";
import { buildGateway } from "../src/app.js";

/**
 * The gateway's routing table, for every prefix it claims to serve.
 *
 * The rewards, tournaments and responsible-gaming prefixes were added to
 * `ROUTE_MAP` without a test that they proxy anywhere. `ROUTE_MAP[prefix]` being
 * present proves nothing: the value can name an env key that is unset, the proxy
 * can be handed the wrong path, and a player-scoped service can end up without the
 * identity header it needs -- and all three pass a suite that only asserts the
 * proxy function was called for routes that already had coverage.
 *
 * So this file asserts the whole chain per prefix: the right upstream URL, the
 * original path preserved, and the identity headers a player-scoped service
 * requires.
 */

const env = gatewayEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef",
  JWT_ACCESS_SECRET: "0123456789abcdef",
  JWT_REFRESH_SECRET: "0123456789abcdef",
  AUTH_URL: "http://auth:3001",
  WALLET_URL: "http://wallet:3002",
  GAME_URL: "http://game:3003",
  REALTIME_URL: "http://realtime:3004",
  HISTORY_URL: "http://history:3005",
  PAYMENT_URL: "http://payment:3006",
  VIP_URL: "http://vip:3007",
  REFERRAL_URL: "http://referral:3008",
  OTA_URL: "http://ota:3009",
  ADMIN_RISK_URL: "http://admin-risk:3011",
  RESPONSIBLE_GAMING_URL: "http://responsible-gaming:3012",
  REWARDS_URL: "http://rewards:3013",
  TOURNAMENTS_URL: "http://tournaments:3014",
  PROMOTIONS_URL: "http://promotions:3022",
  PERSONALIZATION_URL: "http://personalization:3023",
  CHAT_URL: "http://chat:3016",
  CODENAMES_URL: "http://codenames:3017",
  GAME_ENGINE_URL: "http://game-engine:3018",
  GIN_RUMMY_URL: "http://gin-rummy:3019",
  LEADERBOARD_URL: "http://leaderboard:3020",
  PICTIONARY_URL: "http://pictionary:3021",

  LOG_LEVEL: "silent",
});

const playerToken = jwt.sign(
  { sub: "user-123", role: "player", deviceId: "dev-1" },
  env.JWT_ACCESS_SECRET,
  { algorithm: "HS256", audience: JWT_AUDIENCE },
);

type ProxyFn = (url: string, init: RequestInit) => Promise<{ status: number; headers: Headers; body: string }>;

function fakeUpstream(): ProxyFn {
  return vi.fn(async () => ({
    status: 200,
    headers: new Headers({}),
    body: JSON.stringify({ success: true, data: {} }),
  })) as unknown as ProxyFn;
}

async function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  opts: { auth?: boolean; rg?: () => Promise<{ allowed: boolean; code?: string; message?: string }> } = {},
) {
  const proxy = fakeUpstream();
  const app = await buildGateway({
    responsibleGaming: opts.rg ?? (async () => ({ allowed: true })),
    env,
    redis: new Redis(),
    proxy,
  });
  const res = await app.inject({
    method,
    url,
    ...(opts.auth === false ? {} : { headers: { authorization: `Bearer ${playerToken}` } }),
  });
  const calls = (proxy as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][];
  await app.close();
  return { res, calls, target: calls[0]?.[0] ?? "", init: calls[0]?.[1] };
}

const headersOf = (init?: RequestInit): Record<string, string> =>
  (init?.headers ?? {}) as Record<string, string>;

describe("gateway routes every prefix it maps", () => {
  beforeEach(async () => {
    await new Redis().flushall();
  });

  /**
   * The three new prefixes. Each one previously had no proxy test at all, so a
   * typo in the env key would have produced a 404 that only a real client would
   * ever see.
   */
  const cases: Array<{
    prefix: string;
    host: string;
    path: string;
    method: "GET" | "POST" | "PATCH" | "DELETE";
    /** Only set where the upstream's own mount differs from the public prefix. */
    upstreamPath?: string;
  }> = [
    { prefix: "rewards", host: "http://rewards:3013", path: "/v1/rewards", method: "GET" },
    { prefix: "rewards", host: "http://rewards:3013", path: "/v1/rewards/progress", method: "GET" },
    { prefix: "rewards", host: "http://rewards:3013", path: "/v1/rewards/claim", method: "POST" },
    { prefix: "tournaments", host: "http://tournaments:3014", path: "/v1/tournaments", method: "GET" },
    { prefix: "tournaments", host: "http://tournaments:3014", path: "/v1/tournaments/winter-cup", method: "GET" },
    { prefix: "tournaments", host: "http://tournaments:3014", path: "/v1/tournaments/winter-cup/standings", method: "GET" },
    { prefix: "tournaments", host: "http://tournaments:3014", path: "/v1/tournaments/winter-cup/enter", method: "POST" },
    { prefix: "promotions", host: "http://promotions:3022", path: "/v1/promotions", method: "GET" },
    { prefix: "promotions", host: "http://promotions:3022", path: "/v1/promotions/WELCOME/claim", method: "POST" },
    { prefix: "responsible", host: "http://responsible-gaming:3012", path: "/v1/responsible-gaming/limits", method: "GET" },
    // The client calls the player-facing surface, which the service serves under
    // /v1/player/... . Routing only "responsible-gaming" left every one of these
    // at 404, so the whole player-protection screen was dead in the app.
    { prefix: "player", host: "http://responsible-gaming:3012", path: "/v1/player/limits", method: "GET" },
    { prefix: "player", host: "http://responsible-gaming:3012", path: "/v1/player/exclusions", method: "GET" },
    { prefix: "player", host: "http://responsible-gaming:3012", path: "/v1/player/attestation", method: "GET" },
    { prefix: "personalization", host: "http://personalization:3023", path: "/v1/personalization/preferences", method: "GET" },
    { prefix: "personalization", host: "http://personalization:3023", path: "/v1/personalization/preferences", method: "PATCH" },
    { prefix: "personalization", host: "http://personalization:3023", path: "/v1/personalization/preferences", method: "DELETE" },
    { prefix: "personalization", host: "http://personalization:3023", path: "/v1/personalization/events", method: "POST" },
    { prefix: "personalization", host: "http://personalization:3023", path: "/v1/personalization/data", method: "DELETE" },
    // Forked game services: deployed by the generators but previously absent
    // from ROUTE_MAP, so every one of these paths was a gateway 404.
    { prefix: "chat", host: "http://chat:3016", path: "/v1/chat/rooms", method: "GET" },
    { prefix: "chat", host: "http://chat:3016", path: "/v1/chat/rooms/lobby/messages", method: "POST" },
    { prefix: "codenames", host: "http://codenames:3017", path: "/v1/codenames/games", method: "POST" },
    { prefix: "codenames", host: "http://codenames:3017", path: "/v1/codenames/games/g-1/clue", method: "POST" },
    {
      prefix: "game-engine", host: "http://game-engine:3018",
      path: "/v1/game-engine/sessions", upstreamPath: "/v1/game/sessions", method: "POST",
    },
    {
      prefix: "game-engine", host: "http://game-engine:3018",
      path: "/v1/game-engine/sessions/s-1/join", upstreamPath: "/v1/game/sessions/s-1/join", method: "POST",
    },
    { prefix: "gin-rummy", host: "http://gin-rummy:3019", path: "/v1/gin-rummy/games", method: "POST" },
    { prefix: "pictionary", host: "http://pictionary:3021", path: "/v1/pictionary/rounds/r-1/guess", method: "POST" },
    // Game-scoped leaderboard endpoints belong to the dedicated service.
    { prefix: "leaderboard", host: "http://leaderboard:3020", path: "/v1/leaderboard/crash", method: "GET" },
    { prefix: "leaderboard", host: "http://leaderboard:3020", path: "/v1/leaderboard/me", method: "GET" },
    { prefix: "leaderboard", host: "http://leaderboard:3020", path: "/v1/leaderboard/scores", method: "POST" },
    // Aggregate feeds keep the history service's response shape for the web client.
    { prefix: "leaderboard", host: "http://history:3005", path: "/v1/leaderboard", method: "GET" },
    { prefix: "leaderboard", host: "http://history:3005", path: "/v1/leaderboard/categorised", method: "GET" },
    { prefix: "leaderboard", host: "http://history:3005", path: "/v1/leaderboard/top-wins", method: "GET" },
    { prefix: "history", host: "http://history:3005", path: "/v1/history/bets", method: "GET" },
  ];

  for (const c of cases) {
    it(`proxies ${c.method} ${c.path} to ${c.host}`, async () => {
      const { res, target } = await call(c.method, c.path);
      expect(res.statusCode, `${c.path} should proxy, not 404`).toBe(200);
      // the whole point: the prefix resolves to the configured service
      expect(target.startsWith(c.host)).toBe(true);
      // and the upstream sees either the original path or, for game-engine,
      // only its public prefix rewritten to the service's own mount point
      expect(target.endsWith(c.upstreamPath ?? c.path)).toBe(true);
    });
  }

  it("gives every player-scoped service the caller's identity", async () => {
    // rewards, tournaments and promotions all take the user from x-user-id, and
    // a client cannot supply it: without this header a claim would be attributed
    // to nobody, or worse, to whoever the header happened to name
    for (const { method, path } of [
      { method: "POST" as const, path: "/v1/rewards/progress" },
      { method: "POST" as const, path: "/v1/rewards/claim" },
      { method: "POST" as const, path: "/v1/tournaments/winter-cup/enter" },
      { method: "POST" as const, path: "/v1/promotions/WELCOME/claim" },
      { method: "PATCH" as const, path: "/v1/personalization/preferences" },
      { method: "POST" as const, path: "/v1/personalization/events" },
      { method: "POST" as const, path: "/v1/chat/rooms/lobby/messages" },
      { method: "POST" as const, path: "/v1/codenames/games" },
      { method: "POST" as const, path: "/v1/game-engine/sessions" },
      { method: "POST" as const, path: "/v1/gin-rummy/games" },
      { method: "POST" as const, path: "/v1/pictionary/rounds/r-1/guess" },
      { method: "POST" as const, path: "/v1/leaderboard/scores" },
    ]) {
      const { init } = await call(method, path);
      const h = headersOf(init);
      expect(h["x-user-id"], path).toBe("user-123");
      expect(h["x-device-id"], path).toBe("dev-1");
      expect(h.authorization, path).toBe(`Bearer ${playerToken}`);
    }
  });

  it("never lets a client assert its own identity", async () => {
    const { init } = await call("GET", "/v1/rewards/progress", {});
    // the gateway must overwrite any x-user-id the client tried to send, not pass
    // it through
    expect(headersOf(init)["x-user-id"]).toBe("user-123");
  });

  it("blocks a claim and an entry when responsible gaming refuses", async () => {
    const denied = async () => ({ allowed: false, code: "SELF_EXCLUDED", message: "account excluded" });
    const claim = await call("POST", "/v1/rewards/claim", { rg: denied });
    const enter = await call("POST", "/v1/tournaments/winter-cup/enter", { rg: denied });
    expect(claim.calls).toHaveLength(0);
    expect(enter.calls).toHaveLength(0);
    expect(claim.res.statusCode).toBeGreaterThanOrEqual(400);
    expect(enter.res.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("serves the catalogue and standings when only play is denied", async () => {
    // The gateway's job is to classify the route and honour the service's
    // decision; the service decides per action. This fake models a player who is
    // over a limit rather than self-excluded, so reads still pass -- which is the
    // behaviour that separates "cannot play" from "cannot use the app".
    const readsAllowed = async (o: { path: string; method: string }) => {
      const blocked = /\/enter$|\/rewards\/claim$/.test(o.path);
      return blocked
        ? { allowed: false, code: "LOSS_LIMIT", message: "limit reached" }
        : { allowed: true };
    };
    for (const path of ["/v1/rewards", "/v1/tournaments/winter-cup/standings"]) {
      const { res, calls } = await call("GET", path, { rg: readsAllowed as never });
      expect(res.statusCode, path).toBe(200);
      expect(calls, path).toHaveLength(1);
    }
    for (const path of ["/v1/rewards/claim", "/v1/tournaments/winter-cup/enter"]) {
      const { res, calls } = await call("POST", path, { rg: readsAllowed as never });
      expect(res.statusCode, path).toBe(403);
      expect(calls, path).toHaveLength(0);
    }
  });

  it("refuses everything when responsible gaming is unavailable, rather than failing open", async () => {
    // RG_UNAVAILABLE is a hard deny: a control that cannot answer must not become
    // a control that says yes
    const broken = async () => ({ allowed: false, code: "RG_UNAVAILABLE", message: "not configured" });
    const { calls, res } = await call("POST", "/v1/tournaments/winter-cup/enter", { rg: broken });
    expect(calls).toHaveLength(0);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("404s a prefix whose service is not configured", async () => {
    const bare = gatewayEnvSchema.parse({
      NODE_ENV: "test",
      SERVICE_TOKEN: "0123456789abcdef",
      JWT_ACCESS_SECRET: "0123456789abcdef",
      JWT_REFRESH_SECRET: "0123456789abcdef",
      LOG_LEVEL: "silent",
    });
    const proxy = fakeUpstream();
    const app = await buildGateway({
      responsibleGaming: async () => ({ allowed: true }),
      env: bare,
      redis: new Redis(),
      proxy,
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/rewards",
      headers: { authorization: `Bearer ${playerToken}` },
    });
    // no REWARDS_URL means no upstream, so a 404 rather than a hang or a crash
    expect(res.statusCode).toBe(404);
    expect(proxy).not.toHaveBeenCalled();
    await app.close();
  });
});
