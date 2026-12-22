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

const makeWallet = (results: boolean[] = [true]) => {
  const calls: Array<{ userId: string; amount: string; rewardId: string; reason: string }> = [];
  return {
    calls,
    creditBonus: async (input: { userId: string; amount: string; rewardId: string; reason: string }) => {
      calls.push(input);
      return { ok: results.shift() ?? true };
    },
  };
};

const makeApp = (repo: InMemoryPromotionsRepository, wallet = makeWallet()) =>
  buildPromotionsService({ env, repo, wallet });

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

  it("does not record an unpaid claim, and retries with the same bonus reference", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const wallet = makeWallet([false, true]);
    const app = await makeApp(repo, wallet);
    const headers = { "x-user-id": "user-claim" };
    const failed = await app.inject({ method: "POST", url: "/v1/promotions/WELCOME/claim", headers });
    expect(failed.statusCode).toBe(502);
    expect(repo.claims).toHaveLength(0);
    expect(repo.promotions[0]!.claimsCount).toBe(0);

    const retried = await app.inject({ method: "POST", url: "/v1/promotions/WELCOME/claim", headers });
    expect(retried.statusCode).toBe(201);
    expect(repo.claims).toHaveLength(1);
    expect(wallet.calls).toHaveLength(2);
    expect(wallet.calls[1]!.rewardId).toBe(wallet.calls[0]!.rewardId);
    await app.close();
  });

  it("refuses to claim when no wallet is configured", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const app = await buildPromotionsService({ env, repo, wallet: null });
    const res = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-no-wallet" },
    });
    expect(res.statusCode).toBe(503);
    expect(repo.claims).toHaveLength(0);
    await app.close();
  });

  it("does not hand out more claims than maxClaims", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo({ maxClaims: 1 })]);
    const app = await makeApp(repo);
    const first = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-first" },
    });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({
      method: "POST", url: "/v1/promotions/WELCOME/claim", headers: { "x-user-id": "user-second" },
    });
    // the pre-check sees the first claim's incremented counter and refuses it
    expect(second.statusCode).toBe(400);
    expect(repo.claims).toHaveLength(1);
    expect(repo.promotions[0]!.claimsCount).toBe(1);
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
});
