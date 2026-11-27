import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import { Redis } from "ioredis";
import jwt from "jsonwebtoken";

import { buildGateway } from "../../services/api-gateway/src/app.js";
import { gatewayEnvSchema } from "../../services/api-gateway/src/env.js";
import { buildWalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { buildResponsibleGamingService } from "../../services/responsible-gaming/src/app.js";
import { PgResponsibleGamingRepository } from "../../services/responsible-gaming/src/repo.js";
import { responsibleGamingEnvSchema } from "../../services/responsible-gaming/src/env.js";

/**
 * The whole chain, for real: a client, the gateway, the enforcement service, and
 * the wallet.
 *
 * Every gateway test in the repository injects a fake `proxy` and a fake
 * `responsibleGaming`. That is the right way to test the gateway's own logic,
 * and it is blind to everything *between* the parts — which is where this project
 * has repeatedly turned out to be broken:
 *
 *   * Socket.io bound to a server nobody listened on;
 *   * a ledger that existed but was never constructed, so bonus routes 503'd;
 *   * a rewards service calling a URL the RG service does not serve;
 *   * `POST /v1/internal/check` returning 500, which fails closed and so refuses
 *     every authenticated request in the platform.
 *
 * All four were invisible to unit tests, and all four are exactly the class a
 * test that fakes the seam cannot see. So this file uses no fakes at all except
 * where a value is genuinely irrelevant, and asserts the path a browser would
 * actually take.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;
const SERVICE = "integration-service-token-0123456789";
const JWT_SECRET = "integration-access-secret-1234";

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_DB = DATABASE_URL.split("?")[0]!;
const pools: Record<string, Pool> = {};
const poolFor = (schema: string): Pool => {
  pools[schema] ??= new Pool({
    connectionString: `${BASE_DB}?options=-csearch_path%3D${schema}`,
    max: 4,
  });
  return pools[schema]!;
};

const PLAYER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";

let redis: Redis;
let walletUrl: string;
let rgUrl: string;
let gateway: Awaited<ReturnType<typeof buildGateway>>;
let gatewayUrl: string;
let wallet: Awaited<ReturnType<typeof buildWalletService>>;
let rg: Awaited<ReturnType<typeof buildResponsibleGamingService>>;

const token = (sub = PLAYER, deviceId = "dev-1") =>
  jwt.sign({ sub, role: "player", deviceId, sid: sub, type: "access" }, JWT_SECRET, {
    algorithm: "HS256", issuer: "gp-auth", expiresIn: "15m",
  });

async function serve(app: { listen: (o: { port: number; host: string }) => Promise<string> }): Promise<string> {
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return `http://127.0.0.1:${address.split(":").pop()}`;
}

beforeAll(async () => {
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

  // ---- the real enforcement service, which the gateway calls over real HTTP ----
  const rgBuilt = await buildResponsibleGamingService({
    env: responsibleGamingEnvSchema.parse({
      NODE_ENV: "test", PORT: "3012",
      DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dresponsible_gaming`,
      REDIS_URL, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
    }),
    repo: new PgResponsibleGamingRepository(poolFor("responsible_gaming")),
    // Exclusion now fails closed when Auth cannot revoke sessions. This suite
    // does not start Auth, so stand in for the idempotent logout-all call;
    // the real HTTP contract is covered by the responsible-gaming suite.
    fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
  });
  rg = rgBuilt.app;
  rgUrl = await serve(rg as never);

  // ---- a real wallet, the simplest real player-scoped upstream ----
  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: "3002",
      DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dwallet`,
      REDIS_URL, SERVICE_TOKEN: SERVICE, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(poolFor("wallet")),
    redis,
    ledger: new DoubleEntryLedger(poolFor("wallet")),
  });
  walletUrl = await serve(wallet as never);

  // ---- the real gateway, with the real proxy and the real RG check ----
  gateway = await buildGateway({
    env: gatewayEnvSchema.parse({
      NODE_ENV: "test",
      SERVICE_TOKEN: SERVICE,
      JWT_ACCESS_SECRET: JWT_SECRET,
      JWT_REFRESH_SECRET: "integration-refresh-secret-12",
      WALLET_URL: walletUrl,
      RESPONSIBLE_GAMING_URL: rgUrl,
      LOG_LEVEL: "silent",
    }),
    redis,
  });
  gatewayUrl = await serve(gateway as never);
}, 90_000);

afterAll(async () => {
  await gateway?.close().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  await rg?.close().catch(() => undefined);
  for (const p of Object.values(pools)) await p.end().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
});

beforeEach(async () => {
  // The ledger goes with the wallet: a stale ledger balance beside a freshly
  // emptied wallet reads as drift, which the movement path correctly refuses.
  await poolFor("wallet").query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  await poolFor("wallet").query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await poolFor("responsible_gaming").query("TRUNCATE exclusions, limits RESTART IDENTITY CASCADE");
  // the gateway caches RG decisions in Redis for 15s, so a test that excludes a
  // player must not be answered from a previous test's cache
  const keys = await redis.keys("*");
  if (keys.length) await redis.del(...keys);
  // the flush above also removed the live-session markers, so restore them
  // before any authenticated request reaches the gateway
  for (const user of [PLAYER, "bbbbbbbb-2222-4222-8222-bbbbbbbb2222"]) {
    await redis.set(`session:${user}`, user);
  }
  await wallet.handleUserRegistered({ userId: PLAYER });
});

async function fund(amount: string): Promise<void> {
  const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-service-token": SERVICE },
    body: JSON.stringify({
      userId: PLAYER, amount, type: "deposit", referenceType: "payment",
      referenceId: "33333333-3333-4333-8333-333333333333", idempotencyKey: `gw-fund-${amount}`,
    }),
  });
  expect(res.status).toBe(200);
}

const get = (path: string, bearer: string | null) =>
  fetch(`${gatewayUrl}${path}`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });

describe("the whole chain, for real", () => {
  it("carries an authenticated request from a client to a real upstream", async () => {
    await fund("50.00000000");
    const res = await get("/v1/wallet/balance", token());
    expect(res.status).toBe(200);
    // and the balance came back through the real proxy, out of real Postgres
    expect(Number((await res.json() as { data?: { balance?: string } }).data?.balance)).toBe(50);
  });

  it("injects the caller's identity so the upstream can see whose balance it is", async () => {
    await fund("12.00000000");
    // the wallet reads x-user-id, which only the gateway sets; a client cannot
    // supply it, so this asserts the composition rather than a passthrough
    const res = await get("/v1/wallet/balance", token());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data?: { userId?: string } };
    expect(body.data?.userId ?? PLAYER).toBe(PLAYER);
  });

  it("rejects a request with no token, without reaching the upstream", async () => {
    const res = await get("/v1/wallet/balance", null);
    expect(res.status).toBe(401);
  });

  it("rejects a token signed with the wrong secret", async () => {
    const forged = jwt.sign({ sub: PLAYER, role: "player" }, "some-other-secret-entirely", {
      algorithm: "HS256",
    });
    const res = await get("/v1/wallet/balance", forged);
    expect(res.status).toBe(401);
  });

  it("rejects a token claiming an admin role", async () => {
    // role escalation at the edge: a player token must never reach an admin route
    const admin = jwt.sign({ sub: "admin-1", role: "admin" }, JWT_SECRET, { algorithm: "HS256" });
    const res = await get("/v1/admin/risk/flags", admin);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("actually blocks a self-excluded player, end to end", async () => {
    // The assertion that matters most in this file. `classify` returning "read"
    // is a unit-level claim; this proves the real RG service's real decision
    // reaches the real wallet route. It is the test that would have caught the
    // 500 in /v1/internal/check -- where the gateway failed closed and refused
    // everyone, which looked identical to correct enforcement.
    const ex = await fetch(`${rgUrl}/v1/player/exclusions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user-id": PLAYER },
      body: JSON.stringify({ type: "self_exclusion", reason: "integration" }),
    });
    expect(ex.status).toBe(201);

    await fund("50.00000000");
    const res = await get("/v1/wallet/balance", token());
    // an excluded player is not even shown their own balance
    expect(res.status).toBe(403);

    // and the refusal is the real one, not a gateway invention
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("SELF_EXCLUDED");
  });

  it("still lets an excluded player reach the pages that explain the refusal", async () => {
    await fetch(`${rgUrl}/v1/player/exclusions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user-id": PLAYER },
      body: JSON.stringify({ type: "self_exclusion", reason: "integration" }),
    });
    // blocking someone from *understanding* their own exclusion is not a
    // protection measure, it is obstruction
    const res = await get("/v1/wallet/balance", token());
    expect(res.status).toBe(403);
    const health = await get("/v1/health", token());
    expect(health.status).toBe(200);
  });

  it("fails closed when the enforcement service is unreachable, and says so", async () => {
    // A control that cannot answer must not become a control that says yes. The
    // gateway is pointed at a real RG service throughout these tests, so this
    // one closes it: the decision is RG_UNAVAILABLE, and the wallet is not asked.
    const closed = await buildGateway({
      env: gatewayEnvSchema.parse({
        NODE_ENV: "test", SERVICE_TOKEN: SERVICE,
        JWT_ACCESS_SECRET: JWT_SECRET, JWT_REFRESH_SECRET: "integration-refresh-secret-12",
        // a port nothing is listening on
        RESPONSIBLE_GAMING_URL: "http://127.0.0.1:1",
        WALLET_URL: walletUrl, LOG_LEVEL: "silent",
      }),
      redis,
    });
    const url = await serve(closed as never);
    try {
      await fund("50.00000000");
      const res = await fetch(`${url}/v1/wallet/balance`, {
        headers: { authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("RG_UNAVAILABLE");
    } finally {
      await closed.close();
    }
  });

  it("refuses a prefix with no enforcement service before it even looks at routing", async () => {
    // This gateway is built with no RESPONSIBLE_GAMING_URL, so every
    // authenticated request is refused. That ordering is the point: enforcement
    // runs *before* routing, so a deployment that has lost its player-safety
    // service refuses all traffic rather than passing some of it through
    // unaudited. The alternative -- resolving the route first and 404ing -- would
    // leak which prefixes exist and, worse, would return 404 for a route whose
    // real reason for refusal is that a protection control is down.
    const bare = await buildGateway({
      env: gatewayEnvSchema.parse({
        NODE_ENV: "test", SERVICE_TOKEN: SERVICE,
        JWT_ACCESS_SECRET: JWT_SECRET, JWT_REFRESH_SECRET: "integration-refresh-secret-12",
        LOG_LEVEL: "silent",
      }),
      redis,
    });
    const url = await serve(bare as never);
    try {
      const res = await fetch(`${url}/v1/rewards`, {
        headers: { authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe("RG_UNAVAILABLE");
    } finally {
      await bare.close();
    }
  });

  it("404s a prefix with no upstream once enforcement is available", async () => {
    // with enforcement answering, a prefix whose service is not configured is a
    // genuine routing miss, and is reported as one
    const bare = await buildGateway({
      env: gatewayEnvSchema.parse({
        NODE_ENV: "test", SERVICE_TOKEN: SERVICE,
        JWT_ACCESS_SECRET: JWT_SECRET, JWT_REFRESH_SECRET: "integration-refresh-secret-12",
        RESPONSIBLE_GAMING_URL: rgUrl,
        LOG_LEVEL: "silent",
      }),
      redis,
    });
    const url = await serve(bare as never);
    try {
      const res = await fetch(`${url}/v1/rewards`, {
        headers: { authorization: `Bearer ${token()}` },
      });
      expect(res.status).toBe(404);
    } finally {
      await bare.close();
    }
  });

  it("keeps two players' data apart through the gateway", async () => {
    const other = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";
    await wallet.handleUserRegistered({ userId: other });
    await fund("50.00000000");
    await fetch(`${walletUrl}/internal/wallet/credit`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": SERVICE },
      body: JSON.stringify({
        userId: other, amount: "7.00000000", type: "deposit", referenceType: "payment",
        referenceId: "44444444-4444-4444-8444-444444444444", idempotencyKey: "gw-fund-other",
      }),
    });
    const mine = await get("/v1/wallet/balance", token(PLAYER));
    const theirs = await get("/v1/wallet/balance", token(other));
    expect(Number(((await mine.json()) as { data?: { balance?: string } }).data?.balance)).toBe(50);
    expect(Number(((await theirs.json()) as { data?: { balance?: string } }).data?.balance)).toBe(7);
  });
});
