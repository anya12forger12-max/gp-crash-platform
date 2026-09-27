import { describe, it, expect, beforeEach } from "vitest";
import { vipEnvSchema, type VipEnv } from "../src/env.js";
import { buildVipService } from "../src/app.js";
import { FakeVipRepository } from "./fake-repo.js";
import { currentTier, loyaltyFor, progressTo, rakebackFor } from "../src/vip.js";
import { defaultTiers } from "../src/tiers.js";
import { DEFAULT_TIERS } from "./fake-repo.js";

const env: VipEnv = vipEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  WALLET_URL: "http://wallet:3002",
});

const user = { "x-user-id": "user-1" };
const service = { "x-service-token": env.SERVICE_TOKEN };

describe("tier maths", () => {
  const tiers = [
    { id: 1, name: "Bronze", level: 1, minWager: "0", rakebackPercent: "1.00", loyaltyCoinRate: "0.10" },
    { id: 2, name: "Silver", level: 2, minWager: "1000", rakebackPercent: "2.00", loyaltyCoinRate: "0.20" },
    { id: 3, name: "Gold", level: 3, minWager: "10000", rakebackPercent: "3.00", loyaltyCoinRate: "0.30" },
  ];

  it("picks the highest tier whose floor is met", () => {
    expect(currentTier(tiers, "0").name).toBe("Bronze");
    expect(currentTier(tiers, "999.99").name).toBe("Bronze");
    expect(currentTier(tiers, "1000").name).toBe("Silver");
    expect(currentTier(tiers, "50000").name).toBe("Gold");
  });

  it("measures progress within the tier band, not from zero", () => {
    // a high roller at 10500 has just entered Gold (floor 1000, target 10000)
    const p = progressTo(tiers, "10500");
    expect(p.tier.name).toBe("Gold");
    expect(p.next).toBeNull();
    expect(p.percentToNext).toBe(100);

    const mid = progressTo(tiers, "5500");
    expect(mid.tier.name).toBe("Silver");
    expect(mid.next?.name).toBe("Gold");
    // halfway between 1000 and 10000
    expect(mid.percentToNext).toBe(50);
    expect(mid.wageredToNext).toBe("4500.00000000");
  });

  it("computes rakeback and loyalty coins as percentages", () => {
    expect(rakebackFor("100", "2.00")).toBe("2.00000000");
    expect(rakebackFor("0", "2.00")).toBe("0");
    expect(rakebackFor("-5", "2.00")).toBe("0");
    expect(loyaltyFor("2.00000000", "0.20")).toBe("0.40000000");
    expect(loyaltyFor("0", "0.20")).toBe("0");
  });
});

describe("vip service HTTP", () => {
  let repo: FakeVipRepository;
  let credits: Array<{ userId: string; amount: string; idempotencyKey: string }>;

  beforeEach(() => {
    repo = new FakeVipRepository();
    credits = [];
  });

  const build = (withWallet = true) =>
    buildVipService({
      env,
      repo,
      wallet: withWallet
        ? {
            credit: async (input) => {
                credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
                return true;
              },
          }
        : null,
    });

  it("lists tiers", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/vip/tiers" });
    // asserted against the canonical config, not a hardcoded count: pinning "4"
    // here is exactly how the test drifted away from the spec's 5-tier ladder
    const items = res.json().data.items;
    expect(items).toHaveLength(defaultTiers().length);
    expect(items.map((t: { name: string }) => t.name)).toEqual(DEFAULT_TIERS.map((t) => t.name));
    await app.close();
  });

  it("reports status and creates the progress row on first read", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.tier.name).toBe("Bronze");
    expect(body.totalWagered).toBe("0.00000000");
    expect(body.rakebackAccrued).toBe("0.00000000");
    expect(body.nextTier.name).toBe("Silver");
    await app.close();
  });

  it("re-tiers once the wager floor is crossed", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/internal/vip/activity", headers: service,
      payload: { userId: "user-1", wageredAmount: "2500" },
    });
    expect(res.json().data.tierLevel).toBe(2);
    const status = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(status.json().data.tier.name).toBe("Silver");
    await app.close();
  });

  it("accrues rakeback on activity without paying anything out", async () => {
    const app = await build();
    await app.inject({
      method: "POST", url: "/internal/vip/activity", headers: service,
      payload: { userId: "user-1", wageredAmount: "100", rakebackAmount: "2.5" },
    });
    const status = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(status.json().data.rakebackAccrued).toBe("2.50000000");
    // accrual must not touch the wallet
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("claims rakeback into the wallet and zeroes the accrual", async () => {
    const app = await build();
    await app.inject({
      method: "POST", url: "/internal/vip/activity", headers: service,
      payload: { userId: "user-1", wageredAmount: "100", rakebackAmount: "2.5" },
    });
    const res = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.claimed).toBe("2.50000000");
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amount).toBe("2.50000000");
    const status = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(status.json().data.rakebackAccrued).toBe("0.00000000");
    // Bronze rate 0.10 -> 0.25 coins
    expect(status.json().data.loyaltyCoins).toBe("0.25000000");
    await app.close();
  });

  it("422s a claim with nothing accrued", async () => {
    const app = await build();
    const res = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(res.statusCode).toBe(422);
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("503s a claim when no wallet is configured rather than losing the rakeback", async () => {
    const app = await build(false);
    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");
    const res = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(res.statusCode).toBe(503);
    // the accrual survives so the player can claim once the wallet is back
    expect((await repo.getProgress("user-1"))!.rakebackAccrued).toBe("5.00000000");
    await app.close();
  });

  it("is idempotent for a retried claim", async () => {
    const app = await build();
    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");
    await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    // the second claim has nothing left, so the wallet was credited once
    expect(credits).toHaveLength(1);
    expect(repo.claims).toHaveLength(1);
    await app.close();
  });

  it("401s player routes without a user context and internal routes without a token", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/v1/vip/status" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/internal/vip/activity", payload: {} })).statusCode).toBe(401);
    await app.close();
  });
});

describe("tier ladder is seeded from config", () => {
  let repo: FakeVipRepository;
  let build: (withWallet?: boolean) => ReturnType<typeof buildVipService>;

  beforeEach(() => {
    repo = new FakeVipRepository();
    build = (withWallet = true) =>
      buildVipService({
        env,
        repo,
        wallet: withWallet
          ? { credit: async () => true }
          : null,
      });
  });

  it("the test fake serves the same ladder the migration seeds", () => {
    // guards the single-source-of-truth property whose absence let tests and
    // production diverge: the fake used to hardcode 4 tiers while the spec
    // called for 5 and the database had none at all
    expect(DEFAULT_TIERS).toEqual(defaultTiers());
  });

  it("the configured ladder is the spec's five tiers, ascending", () => {
    const tiers = defaultTiers();
    expect(tiers.map((t) => t.name)).toEqual(["Bronze", "Silver", "Gold", "Platinum", "Diamond"]);
    expect(tiers.map((t) => t.level)).toEqual([1, 2, 3, 4, 5]);
    expect(tiers[0]!.minWager).toBe("0");
  });

  it("thresholds strictly increase so currentTier cannot misassign", () => {
    const mins = defaultTiers().map((t) => Number(t.minWager));
    for (let i = 1; i < mins.length; i++) {
      expect(mins[i]!).toBeGreaterThan(mins[i - 1]!);
    }
  });

  it("persists a tier upgrade and records it in history", async () => {
    const silver = defaultTiers()[1]!;
    const app = await build();
    // the activity handler calls ensure() before accumulating, so mirror that
    await repo.ensureProgress("user-1", defaultTiers()[0]!.id);
    await repo.addWagered("user-1", silver.minWager);

    const res = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.tier.name).toBe(silver.name);

    // stored, not merely computed for that one response
    const stored = await repo.getProgress("user-1");
    expect(stored?.tierId).toBe(silver.id);

    const history = await repo.listTierHistory("user-1");
    expect(history).toHaveLength(1);
    expect(history[0]!.fromTierId).toBe(defaultTiers()[0]!.id);
    expect(history[0]!.toTierId).toBe(silver.id);
    await app.close();
  });

  it("records a tier change once, not on every read", async () => {
    const app = await build();
    await repo.ensureProgress("user-1", defaultTiers()[0]!.id);
    await repo.addWagered("user-1", "1000");
    for (let i = 0; i < 4; i++) {
      const res = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
      expect(res.statusCode).toBe(200);
    }
    expect(await repo.listTierHistory("user-1")).toHaveLength(1);
    await app.close();
  });

  it("an upgrade writes a second history row, not an overwrite", async () => {
    const tiers = defaultTiers();
    const app = await build();
    await repo.ensureProgress("user-1", tiers[0]!.id);
    await repo.addWagered("user-1", tiers[1]!.minWager);
    await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    await repo.addWagered("user-1", String(Number(tiers[2]!.minWager) - Number(tiers[1]!.minWager)));
    await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });

    const history = await repo.listTierHistory("user-1");
    expect(history).toHaveLength(2);
    // newest first, matching the pg repo's ORDER BY changed_at DESC, id DESC
    expect(history.map((h) => h.toTierId)).toEqual([tiers[2]!.id, tiers[1]!.id]);
    // and the chain is linked, not two unrelated rows
    expect(history[1]!.toTierId).toBe(history[0]!.fromTierId);
    await app.close();
  });

  it("reports not-ready rather than healthy when the ladder is unseeded", async () => {
    // an unseeded database used to 500 every authenticated VIP route while
    // /ready still answered 200
    repo.tiers = [];
    const app = await build();
    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().status).toBe("not_ready");
    await app.close();
  });
});
