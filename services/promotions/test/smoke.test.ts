import { describe, it, expect } from "vitest";
import { buildPromotionsService } from "../src/app.js";
import { InMemoryPromotionsRepository } from "../src/repo.js";

const TOKEN = "test-token-12345678";
const env = {
  NODE_ENV: "test",
  PORT: 3022,
  SERVICE_TOKEN: TOKEN,
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  REDIS_URL: "redis://localhost:6379",
  CORS_ORIGIN: "http://localhost",
  LOG_LEVEL: "silent",
  RESPONSIBLE_GAMING_URL: undefined,
  WALLET_URL: undefined,
} as any;

const makeApp = (
  repo: InMemoryPromotionsRepository,
  opts: { rg?: boolean; credit?: boolean } = {},
) => buildPromotionsService({
  env,
  repo,
  // Monetary claims are only allowed with both dependencies present and healthy.
  rg: opts.rg === false ? null : { check: async () => ({ allowed: true }) },
  wallet: opts.credit === false
    ? { credit: async () => false }
    : { credit: async () => true },
});

const promo = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  code: "WELCOME",
  type: "deposit_bonus" as const,
  title: "Welcome Bonus",
  description: "100% up to 1000",
  bonusAmount: "100",
  wageringRequirement: 5,
  maxClaims: 100,
  claimsCount: 0,
  startsAt: "2020-01-01T00:00:00Z",
  expiresAt: "2030-01-01T00:00:00Z",
  active: true,
  ...overrides,
});

describe("promotions service smoke", () => {
  it("health endpoint returns ok", async () => {
    const app = await makeApp(new InMemoryPromotionsRepository());
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", service: "promotions" });
    await app.close();
  });

  it("lists active promotions", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const app = await makeApp(repo);
    const res = await app.inject({ method: "GET", url: "/v1/promotions", headers: { "x-user-id": "user-1" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.items).toHaveLength(1);
    await app.close();
  });

  it("uses decimal math for the wagering target (no float rounding)", async () => {
    const repo = new InMemoryPromotionsRepository();
    // 0.1 * 3 in JS floats is 0.30000000000000004; decimal.js must give "0.3".
    repo.seed([promo({ bonusAmount: "0.1", wageringRequirement: 3 })]);
    const app = await makeApp(repo);
    const res = await app.inject({
      method: "POST",
      url: "/v1/promotions/WELCOME/claim",
      headers: { "x-user-id": "user-decimal" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.claim.wageringTarget).toBe("0.3");
    await app.close();
  });

  it("refuses admin routes without a valid service token", async () => {
    const app = await makeApp(new InMemoryPromotionsRepository());
    const body = {
      code: "BONUS",
      title: "Bonus",
      type: "cashback",
      bonusAmount: "10",
      wageringRequirement: 2,
      maxClaims: 5,
      startsAt: "2020-01-01T00:00:00Z",
      expiresAt: "2030-01-01T00:00:00Z",
    };
    const missing = await app.inject({ method: "POST", url: "/internal/promotions", payload: body });
    expect(missing.statusCode).toBe(401);
    const wrong = await app.inject({
      method: "POST",
      url: "/internal/promotions",
      headers: { "x-service-token": "not-the-right-token" },
      payload: body,
    });
    expect(wrong.statusCode).toBe(401);
    await app.close();
  });

  it("creates, lists and updates catalogue entries through admin routes", async () => {
    const repo = new InMemoryPromotionsRepository();
    const app = await makeApp(repo);
    const auth = { "x-service-token": TOKEN };
    const created = await app.inject({
      method: "POST",
      url: "/internal/promotions",
      headers: auth,
      payload: {
        code: "BONUS",
        title: "Bonus",
        type: "cashback",
        bonusAmount: "10.5",
        wageringRequirement: 2,
        maxClaims: 5,
        startsAt: "2020-01-01T00:00:00Z",
        expiresAt: "2030-01-01T00:00:00Z",
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.promotion).toMatchObject({ code: "BONUS", bonusAmount: "10.5", claimsCount: 0 });
    const id = created.json().data.promotion.id as string;

    const duplicate = await app.inject({
      method: "POST",
      url: "/internal/promotions",
      headers: auth,
      payload: {
        code: "BONUS", title: "Bonus", type: "cashback", bonusAmount: "10",
        maxClaims: 5, startsAt: "2020-01-01T00:00:00Z", expiresAt: "2030-01-01T00:00:00Z",
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const listed = await app.inject({ method: "GET", url: "/internal/promotions", headers: auth });
    expect(listed.json().data.items).toHaveLength(1);

    const updated = await app.inject({
      method: "PATCH",
      url: `/internal/promotions/${id}`,
      headers: auth,
      payload: { active: false, maxClaims: 9 },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.promotion).toMatchObject({ active: false, maxClaims: 9 });

    const badPatch = await app.inject({
      method: "PATCH",
      url: `/internal/promotions/${id}`,
      headers: auth,
      payload: { maxClaims: -1 },
    });
    expect(badPatch.statusCode).toBe(400);
    await app.close();
  });

  it("fails closed when the responsible-gaming dependency is missing", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const app = await makeApp(repo, { rg: false });
    const res = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(503);
    expect(repo.claims).toHaveLength(0);
    await app.close();
  });

  it("does not create a successful claim when the wallet credit fails", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const published: string[] = [];
    const app = await buildPromotionsService({
      env, repo,
      rg: { check: async () => ({ allowed: true }) },
      wallet: { credit: async () => false },
      publish: async (type) => { published.push(type); return {}; },
    });
    const res = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(503);
    expect(repo.claims).toHaveLength(0);
    expect(repo.promotions[0]!.claimsCount).toBe(0);
    expect(published).toHaveLength(0);
    await app.close();
  });

  it("refuses a claim when responsible gaming says the player is excluded", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const app = await buildPromotionsService({
      env, repo,
      rg: { check: async () => ({ allowed: false, reason: "self-excluded" }) },
      wallet: { credit: async () => true },
    });
    const res = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("self-excluded");
    expect(repo.claims).toHaveLength(0);
    await app.close();
  });
});
