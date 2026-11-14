import { describe, it, expect } from "vitest";
import { buildPromotionsService } from "../src/app.js";
import { InMemoryPromotionsRepository } from "../src/repo.js";

describe("promotions service smoke", () => {
  it("health endpoint returns ok", async () => {
    const repo = new InMemoryPromotionsRepository();
    const app = await buildPromotionsService({ env: { NODE_ENV: "test", PORT: 3000, SERVICE_TOKEN: "test-token-12345678", JWT_ACCESS_SECRET: "a".repeat(32), JWT_REFRESH_SECRET: "b".repeat(32), REDIS_URL: "redis://localhost:6379", CORS_ORIGIN: "http://localhost", LOG_LEVEL: "silent", RESPONSIBLE_GAMING_URL: undefined, WALLET_URL: undefined } as any, repo });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("lists active promotions", async () => {
    const repo = new InMemoryPromotionsRepository();
    repo.seed([{
      id: "p1", code: "WELCOME", type: "deposit_bonus", title: "Welcome Bonus", description: "100% up to 1000",
      bonusAmount: "100", wageringRequirement: 5, maxClaims: 100, claimsCount: 0,
      startsAt: "2020-01-01T00:00:00Z", expiresAt: "2030-01-01T00:00:00Z", active: true,
    }]);
    const app = await buildPromotionsService({ env: { NODE_ENV: "test", PORT: 3000, SERVICE_TOKEN: "test-token-12345678", JWT_ACCESS_SECRET: "a".repeat(32), JWT_REFRESH_SECRET: "b".repeat(32), REDIS_URL: "redis://localhost:6379", CORS_ORIGIN: "http://localhost", LOG_LEVEL: "silent", RESPONSIBLE_GAMING_URL: undefined, WALLET_URL: undefined } as any, repo });
    const res = await app.inject({ method: "GET", url: "/v1/promotions", headers: { "x-user-id": "user-1" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.items).toHaveLength(1);
    await app.close();
  });
});
