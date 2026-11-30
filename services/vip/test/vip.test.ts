import { describe, it, expect, beforeEach } from "vitest";
import { vipEnvSchema, type VipEnv } from "../src/env.js";
import { buildVipService } from "../src/app.js";
import { FakeVipRepository } from "./fake-repo.js";
import { currentTier, houseEdgeFor, loyaltyFor, progressTo, rakebackFor } from "../src/vip.js";
import { defaultTiers } from "../src/tiers.js";
import { applySettledBet } from "../src/activity.js";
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

  it("derives the rakeback base from stake minus payout", () => {
    expect(houseEdgeFor("100", "0")).toBe("100.00000000");
    expect(houseEdgeFor("100", "60")).toBe("40.00000000");
    expect(houseEdgeFor("100", "100")).toBe("0");
    expect(houseEdgeFor("100", "150")).toBe("0");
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

  /**
   * The V1 double-pay defect, made reproducible.
   *
   * A wallet that *commits* the credit and then fails the HTTP response is the
   * ambiguous case: the money moved, the caller saw a failure. Before this fix
   * the route derived a *new* key on retry (countClaims rotated), the wallet
   * credited again, and the ledger had two entries for one accrual.
   *
   * Now the first request leaves the claim pending; the retry settles the
   * *stored* key. The wallet mock replays same-key credits like the real
   * `move()` does, so the ledger grows only on the first commit.
   */
  it("does not double-pay when the first credit is ambiguous (V1)", async () => {
    const ledger = new Map<string, string>();
    let ambiguous = true;
    const app = await buildVipService({
      env,
      repo,
      wallet: {
        credit: async (input) => {
          credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
          // commit to the ledger, keyed by idempotency (same replay rule as wallet.move)
          if (!ledger.has(input.idempotencyKey)) ledger.set(input.idempotencyKey, input.amount);
          // first call: response lost after the commit
          if (ambiguous) { ambiguous = false; return false; }
          return true;
        },
      },
    });

    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");

    // first claim: wallet commits then returns false → 502, claim stays pending
    const first = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(first.statusCode).toBe(502);
    expect(repo.claims).toHaveLength(1);
    expect(repo.claims[0]!.status).toBe("pending");
    expect(ledger).toHaveLength(1);

    // retry: settles the *same* stored key → wallet replays, ledger stays 1
    const retry = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data.claimed).toBe("5.00000000");

    // two credit *calls*, same key, one ledger entry — the property that matters
    expect(credits).toHaveLength(2);
    expect(credits[0]!.idempotencyKey).toBe(credits[1]!.idempotencyKey);
    expect(ledger).toHaveLength(1);
    expect(repo.claims).toHaveLength(1);
    expect(repo.claims[0]!.status).toBe("credited");

    // accrual cleared exactly once, coins awarded once
    const progress = await repo.getProgress("user-1");
    expect(progress!.rakebackAccrued).toBe("0.00000000");
    expect(progress!.loyaltyCoins).toBe("0.50000000");
    await app.close();
  });

  /**
   * The V2 staggered race, as a sequential invariant.
   *
   * A concurrent request that reads the count *after* the twin's insert mints a
   * different key; the UNIQUE(key) guard alone cannot stop it. The partial
   * unique index on (user_id) WHERE status='pending' is the only thing that
   * does. This pins the invariant: a second createClaim for the same user while
   * the first is still pending returns null regardless of key.
   */
  it("refuses a second pending claim for the same user even with a different key (V2)", async () => {
    const first = await repo.createClaim({
      userId: "user-1", amount: "5.00000000", loyaltyCoins: "0.50000000",
      walletIdempotencyKey: "rakeback:user-1:0",
    });
    expect(first).not.toBeNull();

    // a staggered twin: different key, same user — must be rejected
    const twin = await repo.createClaim({
      userId: "user-1", amount: "5.00000000", loyaltyCoins: "0.50000000",
      walletIdempotencyKey: "rakeback:user-1:1",
    });
    expect(twin).toBeNull();
    expect(repo.claims).toHaveLength(1);
  });

  /**
   * Settle-with-remainder: concurrent activity can raise the accrual *above*
   * the pending claim's amount between the initial read and the settle. The
   * old `setRakebackAccrued(userId, "0")` wiped the extra coins; the new
   * `subtractRakebackAccrued` leaves the residual claimable.
   */
  it("leaves concurrent extra accrual claimable after settling a pending claim", async () => {
    const app = await build();
    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");

    // wallet goes down mid-claim: pending = 5, accrual = 5
    let walletUp = false;
    const appDown = await buildVipService({
      env, repo,
      wallet: { credit: async () => { walletUp = false; return false; } },
    });
    const down = await appDown.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(down.statusCode).toBe(502);
    await appDown.close();

    // more rakeback accrues while the claim is still pending → accrual = 7
    await repo.addRakeback("user-1", "2");

    // wallet comes back: retry settles the *stored* 5, leaving 2
    const up = await buildVipService({
      env, repo,
      wallet: { credit: async () => { walletUp = true; return true; } },
    });
    const retry = await up.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data.claimed).toBe("5.00000000");
    await up.close();

    const progress = await repo.getProgress("user-1");
    expect(progress!.rakebackAccrued).toBe("2.00000000");
    expect(repo.claims).toHaveLength(1);
    expect(repo.claims[0]!.status).toBe("credited");
    expect(walletUp).toBe(true);
    await app.close();
  });

  /**
   * A real wallet rejection (not ambiguous) still leaves the claim pending so
   * a later retry can settle the same key — the player is never told the payout
   * failed *and* forced into a fresh key that might credit twice.
   */
  it("keeps the claim pending when the wallet rejects the credit", async () => {
    let call = 0;
    const app = await buildVipService({
      env, repo,
      wallet: {
        credit: async (input) => {
          credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
          call += 1;
          return call >= 2; // first call rejected, second accepted
        },
      },
    });
    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");

    const first = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(first.statusCode).toBe(502);
    expect(repo.claims[0]!.status).toBe("pending");

    const retry = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(retry.statusCode).toBe(200);
    // same key both times
    expect(credits).toHaveLength(2);
    expect(credits[0]!.idempotencyKey).toBe(credits[1]!.idempotencyKey);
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

  /**
   * A settled bet can accrue after GET /status reads progress but before tier
   * sync takes the row lock. The old code wrote the 900 snapshot back, so the
   * concurrent 500 vanished and the player lost both wagering and tier progress.
   */
  it("keeps wagering that accrues between the status read and the tier lock", async () => {
    const tiers = defaultTiers();
    const app = await build();
    await repo.ensureProgress("user-1", tiers[0]!.id);
    await repo.addWagered("user-1", "900");

    const lockedSync = repo.applyTierChange.bind(repo);
    repo.applyTierChange = async (input) => {
      await repo.addWagered("user-1", "500");
      return lockedSync(input);
    };

    const res = await app.inject({ method: "GET", url: "/v1/vip/status", headers: user });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.totalWagered).toBe("1400.00000000");
    expect(res.json().data.tier.name).toBe(tiers[1]!.name);
    expect((await repo.getProgress("user-1"))!.totalWagered).toBe("1400.00000000");
    const history = await repo.listTierHistory("user-1");
    expect(history).toHaveLength(1);
    expect(history[0]!.totalWagered).toBe("1400.00000000");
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

describe("VIP event ownership and claim settlement", () => {
  it("accrues a settled bet once even when the event is replayed", async () => {
    const repo = new FakeVipRepository();
    const event = { betId: "bet-42", userId: "user-1", amount: "100", status: "cashed_out" };
    await applySettledBet(repo, event);
    await applySettledBet(repo, event);
    await applySettledBet(repo, { ...event, betId: "bet-43" });
    const progress = (await repo.getProgress("user-1"))!;
    expect(progress.totalWagered).toBe("200.00000000");
    // 1% Bronze rakeback on each 100 wager, exactly twice
    expect(progress.rakebackAccrued).toBe("2.00000000");
    expect(repo.betEvents.size).toBe(2);
  });

  it("accrues wagering and rakeback for lost bets, not just cash-outs", async () => {
    const repo = new FakeVipRepository();
    await applySettledBet(repo, {
      betId: "bet-lost", userId: "user-1", amount: "100", payout: "0", status: "lost",
    });
    await applySettledBet(repo, {
      betId: "bet-cancelled", userId: "user-1", amount: "100", payout: "0", status: "cancelled",
    });
    const progress = (await repo.getProgress("user-1"))!;
    expect(progress.totalWagered).toBe("100.00000000");
    // Bronze: 1% of the full house edge on a lost stake
    expect(progress.rakebackAccrued).toBe("1.00000000");
    expect(repo.betEvents.size).toBe(1);
  });

  it("accrues rakeback only on the retained edge of a paid bet", async () => {
    const repo = new FakeVipRepository();
    await applySettledBet(repo, {
      betId: "bet-partial", userId: "user-1", amount: "100", payout: "60", status: "cashed_out",
    });
    await applySettledBet(repo, {
      betId: "bet-overpaid", userId: "user-1", amount: "100", payout: "150", status: "cashed_out",
    });
    const progress = (await repo.getProgress("user-1"))!;
    expect(progress.totalWagered).toBe("200.00000000");
    expect(progress.rakebackAccrued).toBe("0.40000000");
  });

  it("keeps the accrual claimable if the DB settlement after wallet credit fails", async () => {
    const repo = new FakeVipRepository();
    await repo.ensureProgress("user-1", 1);
    await repo.addRakeback("user-1", "5");
    const ledger = new Map<string, string>();
    const app = await buildVipService({
      env,
      repo,
      wallet: {
        credit: async (input) => {
          if (!ledger.has(input.idempotencyKey)) ledger.set(input.idempotencyKey, input.amount);
          return true;
        },
      },
    });
    const settle = repo.settleClaim.bind(repo);
    let first = true;
    repo.settleClaim = async (input) => {
      if (first) { first = false; throw new Error("db unavailable after wallet credit"); }
      return settle(input);
    };

    const failed = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect(ledger.size).toBe(1);
    expect(repo.claims[0]!.status).toBe("pending");
    expect((await repo.getProgress("user-1"))!.rakebackAccrued).toBe("5.00000000");

    // Retry uses the same stored wallet key and settles the same accrual once.
    const retry = await app.inject({ method: "POST", url: "/v1/vip/rakeback/claim", headers: user });
    expect(retry.statusCode).toBe(200);
    expect(ledger.size).toBe(1);
    expect(repo.claims).toHaveLength(1);
    expect(repo.claims[0]!.status).toBe("credited");
    expect((await repo.getProgress("user-1"))!.rakebackAccrued).toBe("0.00000000");
    await app.close();
  });
});
