import { describe, it, expect } from "vitest";
import { buildPromotionsService } from "../../services/promotions/src/app.js";
import { InMemoryPromotionsRepository } from "../../services/promotions/src/repo.js";
import type { PromotionsEnv } from "../../services/promotions/src/env.js";

/**
 * The promotions service, exercised over its real HTTP surface.
 *
 * Promotions is the wallet's player-facing reward rail: a seeded bonus or free
 * bet becomes spendable only after a claim, and the claim is what credits the
 * wallet. The repository is in-memory here (the service owns no schema of its
 * own), so the point of this file is the route layer around it -- the envelope,
 * the status codes, the idempotency of the claim and the wallet credit the
 * happy path triggers.
 */

const env = {
  NODE_ENV: "test",
  PORT: 0,
  SERVICE_TOKEN: "test-token-12345678",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  REDIS_URL: "redis://localhost:6379",
  CORS_ORIGIN: "http://localhost",
  LOG_LEVEL: "silent",
} as unknown as PromotionsEnv;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";

function makeApp(deps: { repo: InMemoryPromotionsRepository; wallet?: unknown } = { repo: new InMemoryPromotionsRepository() }) {
  return buildPromotionsService({
    env,
    repo: deps.repo,
    ...(deps.wallet ? { wallet: deps.wallet } : {}),
  });
}

const promo = (overrides: Partial<Parameters<InMemoryPromotionsRepository["seed"]>[0][number]> = {}) => ({
  id: "promo-1",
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

describe("promotions service over real HTTP", () => {
  it("health answers ok", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", service: "promotions" });
    await app.close();
  });

  it("lists the active promotions behind the success envelope", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo(), promo({ id: "promo-2", code: "EXPIRED", active: false, expiresAt: "2019-01-01T00:00:00Z" })]);
    const app = await makeApp({ repo });
    const res = await app.inject({
      method: "GET",
      url: "/v1/promotions",
      headers: { "x-user-id": USER_ID },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0]).toMatchObject({ code: "WELCOME", claimed: false });
    await app.close();
  });

  it("claims an active promotion exactly once, crediting the bonus wallet on first claim", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([promo()]);
    const credited: Array<{ userId: string; amount: string; rewardId: string }> = [];
    const app = await makeApp({
      repo,
      wallet: {
        // Bonuses go to the dedicated /internal/wallet/credit-bonus rail, whose
        // journal is idempotent on rewardId. The old generic `credit` stub hid
        // that contract from this suite entirely.
        creditBonus: async (input: { userId: string; amount: string; rewardId: string; reason: string }) => {
          credited.push({ userId: input.userId, amount: input.amount, rewardId: input.rewardId });
          return true;
        },
      },
    });

    const first = await app.inject({
      method: "POST",
      url: "/v1/promotions/WELCOME/claim",
      headers: { "x-user-id": USER_ID },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json();
    expect(firstBody.success).toBe(true);
    expect(firstBody.data.claim).toMatchObject({ promotionId: "promo-1", userId: USER_ID, status: "active" });

    const second = await app.inject({
      method: "POST",
      url: "/v1/promotions/WELCOME/claim",
      headers: { "x-user-id": USER_ID },
    });
    expect(second.statusCode).toBe(409);

    expect(credited).toHaveLength(1);
    expect(credited[0]).toMatchObject({ userId: USER_ID, amount: "100" });
    // The rewardId is the claim id: a retry of the credit cannot pay twice.
    expect(credited[0]!.rewardId).toBe(firstBody.data.claim.id);

    const claims = await app.inject({
      method: "GET",
      url: "/v1/promotions/claims",
      headers: { "x-user-id": USER_ID },
    });
    expect(claims.statusCode).toBe(200);
    expect(claims.json().data.items).toHaveLength(1);

    const other = await app.inject({
      method: "POST",
      url: "/v1/promotions/WELCOME/claim",
      headers: { "x-user-id": OTHER_USER_ID },
    });
    expect(other.statusCode).toBe(201);

    await app.close();
  });

  it("refuses to claim an unknown promotion and answers the gateway health check with the service token", async () => {
    const app = await makeApp();
    const missing = await app.inject({
      method: "POST",
      url: "/v1/promotions/NOPE/claim",
      headers: { "x-user-id": USER_ID },
    });
    expect(missing.statusCode).toBe(404);

    const check = await app.inject({
      method: "POST",
      url: "/v1/internal/check",
      headers: { "x-service-token": env.SERVICE_TOKEN },
    });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ success: true, data: { ok: true } });

    const unauthenticated = await app.inject({
      method: "POST",
      url: "/v1/internal/check",
      headers: {},
    });
    expect(unauthenticated.statusCode).toBe(401);

    await app.close();
  });
});
