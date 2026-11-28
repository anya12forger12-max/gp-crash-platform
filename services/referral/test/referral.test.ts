import { describe, it, expect, beforeEach } from "vitest";
import { referralEnvSchema, type ReferralEnv } from "../src/env.js";
import { buildReferralService } from "../src/app.js";
import { runBatchCredit } from "../src/batch.js";
import { CreditLockBusyError, type CreditLock } from "../src/credit-lock.js";
import { FakeReferralRepository } from "./fake-repo.js";
import {
  DEFAULT_TIER_PERCENTS,
  buildChain,
  commissionFor,
  generateCode,
  isValidCode,
  normaliseCode,
  parseTierPercents,
} from "../src/referral.js";

const env: ReferralEnv = referralEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  REFERRAL_TIER_PERCENTS: "5.00,2.00,0.50",
  REFERRAL_MAX_TIERS: 3,
  WALLET_URL: "http://wallet:3002",
  AUTH_URL: "http://auth:3001",
  publicBaseUrl: "https://app.example.com",
} as never);

describe("referral maths", () => {
  it("defaults to the prompt's 5/2/0.5 ladder", () => {
    expect(parseTierPercents(undefined, 3)).toEqual(["5.00", "2.00", "0.50"]);
    expect(DEFAULT_TIER_PERCENTS).toEqual(["5.00", "2.00", "0.50"]);
  });

  it("caps the ladder at the configured depth", () => {
    expect(parseTierPercents("5.00,2.00,0.50,1.00,0.25", 2)).toEqual(["5.00", "2.00"]);
  });

  it("zeroes invalid or absurd percentages rather than paying them", () => {
    // `new Decimal("abc")` throws rather than yielding NaN, so a typo in the
    // env var must be caught and treated as 0 — not crash the service at boot
    expect(parseTierPercents("abc,-1,200,3.00", 4)).toEqual(["0.00", "0.00", "0.00", "3.00"]);
  });

  it("computes commission with decimal.js, rounded down at 8dp", () => {
    expect(commissionFor("100", "5.00")).toBe("5.00000000");
    // commission_percent is a PERCENT: 2.50% of 200 is 5
    expect(commissionFor("200", "2.50")).toBe("5.00000000");
    // a naive multiply would pay 100x; this is the regression guard
    expect(commissionFor("100", "5.00")).not.toBe("500.00000000");
    expect(commissionFor("1000.00000001", "0.50")).toBe("5.00000000");
    // never overpays: a sub-wei remainder is truncated, not rounded up
    expect(commissionFor("0.00000001", "5.00")).toBe("0.00000000");
    expect(commissionFor("0", "5.00")).toBe("0");
    expect(commissionFor("nonsense", "5.00")).toBe("0");
  });

  it("generates codes from an unambiguous alphabet", () => {
    const bytes = new Uint8Array(8);
    for (let i = 0; i < 8; i++) bytes[i] = i * 31;
    const code = generateCode(() => bytes);
    expect(code).toHaveLength(8);
    expect(isValidCode(code)).toBe(true);
    // 0/O and 1/I/L are excluded so a spoken/typed code is never ambiguous
    expect(code).not.toMatch(/[O0I1L]/);
  });

  it("normalises and validates codes", () => {
    expect(normaliseCode("  alice  ")).toBe("ALICE");
    expect(isValidCode("ALICE")).toBe(false);   // too short
    // the alphabet excludes 0/O/1/I/L, so a "readable" code like ALICE123 is
    // deliberately NOT a valid code
    expect(isValidCode("ACEGJMPR")).toBe(true);
    expect(isValidCode("ACEGJMPR".toLowerCase())).toBe(false); // must be normalised first
    expect(isValidCode("ALICE123")).toBe(false); // L, I and 1 are excluded
    expect(isValidCode("ACE0JMPR")).toBe(false); // 0 is excluded
  });
});

describe("buildChain", () => {
  const ladder = ["5.00", "2.00", "0.50"];

  it("maps a direct referrer at tier 1", () => {
    const chain = buildChain("new", "owner", ladder, []);
    expect(chain).toHaveLength(1);
    expect(chain[0]).toMatchObject({ referrerId: "owner", referredId: "new", tierLevel: 1, commissionPercent: "5.00" });
  });

  it("walks up the chain for tiers 2 and 3", () => {
    const existing = [
      { referrerId: "grandpa", referredId: "owner", tierLevel: 1, commissionPercent: "5.00" },
      { referrerId: "great-grandpa", referredId: "grandpa", tierLevel: 1, commissionPercent: "5.00" },
    ];
    const chain = buildChain("new", "owner", ladder, existing);
    expect(chain.map((c) => [c.referrerId, c.tierLevel])).toEqual([
      ["owner", 1],
      ["grandpa", 2],
      ["great-grandpa", 3],
    ]);
    // an ancestor keeps its own frozen rate rather than the level default
    expect(chain[1]!.commissionPercent).toBe("5.00");
  });

  it("stops at the configured depth", () => {
    const existing = [
      { referrerId: "a", referredId: "owner", tierLevel: 1, commissionPercent: "5.00" },
      { referrerId: "b", referredId: "a", tierLevel: 1, commissionPercent: "5.00" },
      { referrerId: "c", referredId: "b", tierLevel: 1, commissionPercent: "5.00" },
    ];
    expect(buildChain("new", "owner", ladder, existing)).toHaveLength(3);
  });

  it("refuses self-referral", () => {
    expect(buildChain("me", "me", ladder, [])).toEqual([]);
  });

  it("breaks a cycle instead of looping forever", () => {
    // corrupt data: owner is "referred" by the new user
    const cyclic = [{ referrerId: "new", referredId: "owner", tierLevel: 1, commissionPercent: "5.00" }];
    const chain = buildChain("new", "owner", ladder, cyclic);
    expect(chain).toHaveLength(1);
  });
});

describe("referral service HTTP", () => {
  let repo: FakeReferralRepository;
  let credits: Array<{ userId: string; amount: string; idempotencyKey: string }>;

  beforeEach(() => {
    repo = new FakeReferralRepository();
    credits = [];
  });

  const build = () =>
    buildReferralService({
      env,
      repo,
      wallet: {
        credit: async (input) => {
          credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
          return true;
        },
      },
      auth: { getUserIdsForDevice: async () => [] },
      publicBaseUrl: "https://app.example.com",
    });

  const auth = { "x-user-id": "user-1" };

  it("issues a code with both a tracking link and an APK deep link", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/referral/code", headers: auth });
    expect(res.statusCode).toBe(200);
    const { code, link, deepLink } = res.json().data;
    expect(isValidCode(code)).toBe(true);
    expect(link).toBe(`https://app.example.com/?ref=${code}`);
    expect(deepLink).toBe(`app://r/${code}`);
    await app.close();
  });

  it("is stable across calls (PK user_id, not per-request)", async () => {
    const app = await build();
    const a = (await app.inject({ method: "GET", url: "/v1/referral/code", headers: auth })).json().data.code;
    const b = (await app.inject({ method: "GET", url: "/v1/referral/code", headers: auth })).json().data.code;
    expect(a).toBe(b);
    await app.close();
  });

  it("401s without a user context", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/referral/code" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("attaches a tier-1 relation on user.registered", async () => {
    const app = await build();
    const owner = await repo.getOrCreateCode("owner-1");
    const res = await app.inject({
      method: "POST",
      url: "/internal/referrals/attach",
      headers: { "x-service-token": env.SERVICE_TOKEN },
      payload: { userId: "new-1", referralCode: owner.code, deviceId: "dev-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ attached: true, tiers: 1 });
    const relations = await repo.listRelations("new-1");
    expect(relations[0]).toMatchObject({ referrerId: "owner-1", tierLevel: 1, commissionPercent: "5.00" });
    await app.close();
  });

  it("rejects self-referral and same-device referral", async () => {
    const app = await build();
    const owner = await repo.getOrCreateCode("owner-1");
    const h = { "x-service-token": env.SERVICE_TOKEN };

    const self = await app.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "owner-1", referralCode: owner.code },
    });
    expect(self.json().data).toMatchObject({ attached: false, reason: "self_referral" });

    const sameDevice = await buildReferralService({
      env, repo,
      wallet: null,
      auth: { getUserIdsForDevice: async () => ["owner-1"] },
    });
    const res = await sameDevice.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "new-2", referralCode: owner.code, deviceId: "dev-1" },
    });
    expect(res.json().data).toMatchObject({ attached: false, reason: "same_device" });
    await app.close();
    await sameDevice.close();
  });

  it("never remaps an already-referred user", async () => {
    const app = await build();
    const first = await repo.getOrCreateCode("owner-1");
    const second = await repo.getOrCreateCode("owner-2");
    const h = { "x-service-token": env.SERVICE_TOKEN };
    await app.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "new-1", referralCode: first.code },
    });
    const again = await app.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "new-1", referralCode: second.code },
    });
    expect(again.json().data).toMatchObject({ attached: false, reason: "already_referred" });
    const relations = await repo.listRelations("new-1");
    expect(relations).toHaveLength(1);
    expect(relations[0]!.referrerId).toBe("owner-1");
    await app.close();
  });

  it("ignores an unknown or malformed code instead of failing registration", async () => {
    const app = await build();
    const h = { "x-service-token": env.SERVICE_TOKEN };
    const unknown = await app.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "new-3", referralCode: "ZZZZZZZZ" },
    });
    expect(unknown.json().data).toMatchObject({ attached: false, reason: "unknown_code" });
    const malformed = await app.inject({
      method: "POST", url: "/internal/referrals/attach", headers: h,
      payload: { userId: "new-4", referralCode: "lowercase!" },
    });
    expect(malformed.json().data).toMatchObject({ attached: false, reason: "invalid_code" });
    await app.close();
  });

  it("requires the service token for the internal attach route", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/internal/referrals/attach",
      payload: { userId: "x", referralCode: "ABCDEFGH" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("reports per-tier stats and a pending claim balance", async () => {
    const app = await build();
    const owner = await repo.getOrCreateCode("owner-1");
    await app.inject({
      method: "POST", url: "/internal/referrals/attach",
      headers: { "x-service-token": env.SERVICE_TOKEN },
      payload: { userId: "referee-1", referralCode: owner.code },
    });
    await repo.insertCommission({
      referrerId: "owner-1", referredId: "referee-1", betId: "bet-1", roundId: "round-1",
      tierLevel: 1, amount: "5.00000000",
    });
    const res = await app.inject({ method: "GET", url: "/v1/referral/stats", headers: { "x-user-id": "owner-1" } });
    const body = res.json().data;
    expect(body.tiers[0]).toMatchObject({ tierLevel: 1, referredCount: 1, commissionPercent: "5.00" });
    expect(body.totalEarned).toBe("5.00000000");
    expect(body.pendingClaim).toBe("5.00000000");
    await app.close();
  });

  it("claims accrued commission into the wallet exactly once", async () => {
    const app = await build();
    await repo.insertCommission({
      referrerId: "user-1", referredId: "referee-1", betId: "bet-1", roundId: "r1",
      tierLevel: 1, amount: "5.00000000",
    });
    const res = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ claimed: "5.00000000", count: 1 });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amount).toBe("5.00000000");

    // a second claim has nothing left, so it cannot pay twice
    const again = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(again.statusCode).toBe(422);
    expect(credits).toHaveLength(1);
    await app.close();
  });

  it("re-reads pending commissions after taking the shared lock", async () => {
    // Simulates another pod inserting a commission after this pod's first
    // read but before the credit lock is held. Reading before the lock would
    // miss the new row and pay only part of the referrer's balance.
    await repo.insertCommission({
      referrerId: "user-1", referredId: "referee-1", betId: "bet-early", roundId: "r1",
      tierLevel: 1, amount: "5.00000000",
    });
    let inserted = false;
    const lateLock: CreditLock = {
      withReferrerLock: async (_referrerId, task) => {
        if (!inserted) {
          inserted = true;
          await repo.insertCommission({
            referrerId: "user-1", referredId: "referee-2", betId: "bet-late", roundId: "r1",
            tierLevel: 1, amount: "2.00000000",
          });
        }
        return task();
      },
    };
    const app = await buildReferralService({
      env, repo, creditLock: lateLock,
      wallet: {
        credit: async (input) => {
          credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
          return true;
        },
      },
      auth: { getUserIdsForDevice: async () => [] },
    });

    const res = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ claimed: "7.00000000", count: 2 });
    expect(credits).toHaveLength(1);
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
    await app.close();
  });

  it("does not pay twice when a claim races the batch timer", async () => {
    // The batch timer and the claim used to read the same uncredited row while
    // a wallet credit was in flight and pay it twice. The timer now owns the
    // per-referrer lock until its credit and mark have finished, so the claim
    // either replays the same key or finds nothing left to claim.
    await repo.insertCommission({
      referrerId: "user-1", referredId: "referee-1", betId: "race-bet", roundId: "race-round",
      tierLevel: 1, amount: "5.00000000",
    });
    let entered: () => void = () => undefined;
    const batchReading = new Promise<void>((resolve) => { entered = resolve; });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen = new Set<string>();
    const paid: string[] = [];
    let first = true;
    const wallet = {
      credit: async (input: { userId: string; amount: string; idempotencyKey: string }) => {
        // hold the batch's credit open so the claim queues behind its lock
        if (first) {
          first = false;
          entered();
          await gate;
        }
        if (seen.has(input.idempotencyKey)) return true; // wallet replay
        seen.add(input.idempotencyKey);
        paid.push(input.amount);
        return true;
      },
    };
    const app = await buildReferralService({
      env, repo, wallet, auth: { getUserIdsForDevice: async () => [] },
      publicBaseUrl: "https://app.example.com",
    });

    const batch = runBatchCredit(repo, wallet);
    await batchReading;
    const claim = app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    release();
    await batch;
    const res = await claim;
    expect([200, 422]).toContain(res.statusCode);
    expect(paid).toEqual(["5.00000000"]);
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
    await app.close();
  });

  it("does not pay twice when a new commission lands between the batch read and the claim read", async () => {
    // The shared idempotency key alone only dedupes identical id sets. With
    // three rows read by the batch and four by the claim, the keys differ and
    // the wallet pays 3 + 4 for four commissions. Both paths now queue on the
    // same per-referrer lock, and the batch re-reads under that lock.
    for (let i = 1; i <= 3; i += 1) {
      await repo.insertCommission({
        referrerId: "user-1", referredId: `referee-${i}`, betId: `race-bet-${i}`, roundId: "race-round",
        tierLevel: 1, amount: "1.00000000",
      });
    }
    let entered: () => void = () => undefined;
    const batchReading = new Promise<void>((resolve) => { entered = resolve; });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen = new Set<string>();
    const paid: string[] = [];
    let first = true;
    const wallet = {
      credit: async (input: { userId: string; amount: string; idempotencyKey: string }) => {
        if (first) {
          first = false;
          entered();
          await gate;
        }
        if (seen.has(input.idempotencyKey)) return true; // wallet replay
        seen.add(input.idempotencyKey);
        paid.push(input.amount);
        return true;
      },
    };
    const app = await buildReferralService({
      env, repo, wallet, auth: { getUserIdsForDevice: async () => [] },
      publicBaseUrl: "https://app.example.com",
    });

    const batch = runBatchCredit(repo, wallet);
    await batchReading;
    await repo.insertCommission({
      referrerId: "user-1", referredId: "referee-4", betId: "race-bet-4", roundId: "race-round",
      tierLevel: 1, amount: "1.00000000",
    });
    const claim = app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    // Let the claim dispatch and read before unblocking the batch. Without the
    // lock it reads four rows while the batch is still holding three; with the
    // lock it queues here and reads only the fourth after the batch has marked
    // the others.
    await new Promise((r) => setTimeout(r, 50));
    release();
    await batch;
    const res = await claim;

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ claimed: "1.00000000", count: 1 });
    expect(paid).toEqual(["3.00000000", "1.00000000"]);
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
    await app.close();
  });

  it("503s the claim when no wallet is configured rather than losing the commission", async () => {
    const app = await buildReferralService({ env, repo, wallet: null, auth: null });
    const res = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(res.statusCode).toBe(503);
    await app.close();
  });

  it("fails closed when another pod holds the credit lock", async () => {
    const busyLock: CreditLock = {
      withReferrerLock: async (referrerId) => { throw new CreditLockBusyError(referrerId); },
    };
    const app = await buildReferralService({
      env, repo, creditLock: busyLock,
      wallet: { credit: async () => true },
      auth: { getUserIdsForDevice: async () => [] },
    });
    const res = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.message).toMatch(/busy/);
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("does not mislabel wallet failures as lock contention", async () => {
    await repo.insertCommission({
      referrerId: "user-1", referredId: "referee-1", betId: "bet-1", roundId: "r1",
      tierLevel: 1, amount: "1.00000000",
    });
    const app = await buildReferralService({
      env, repo,
      wallet: { credit: async () => { throw new Error("wallet offline"); } },
      auth: { getUserIdsForDevice: async () => [] },
    });
    const res = await app.inject({ method: "POST", url: "/v1/referral/claim", headers: auth });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.message).not.toMatch(/busy/);
    expect(repo.commissions.every((c) => !c.credited)).toBe(true);
    await app.close();
  });

  it("paginates commission history", async () => {
    const app = await build();
    for (let i = 0; i < 5; i++) {
      await repo.insertCommission({
        referrerId: "user-1", referredId: `ref-${i}`, betId: `bet-${i}`, roundId: "r1",
        tierLevel: 1, amount: "1.00000000",
      });
    }
    const res = await app.inject({ method: "GET", url: "/v1/referral/commissions?limit=2&offset=0", headers: auth });
    const body = res.json().data;
    expect(body.items).toHaveLength(2);
    expect(body.total).toBe(5);
    expect(body.limit).toBe(2);
    await app.close();
  });

  it("is idempotent for a redelivered bet (UNIQUE bet_id+referrer_id)", async () => {
    const input = {
      referrerId: "owner-1", referredId: "referee-1", betId: "bet-9", roundId: "r9",
      tierLevel: 1, amount: "5.00000000",
    };
    const first = await repo.insertCommission(input);
    const second = await repo.insertCommission(input);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(repo.commissions).toHaveLength(1);
  });

  it("sums tier earnings exactly (Decimal, never float) in /v1/referral/stats", async () => {
    // adversarial triple measured to diverge under float accumulation:
    // float sum renders 25539244.32514855, exact 8dp sum is 25539244.32514854
    const rows = [
      { tierLevel: 1, percent: "5.00", amount: "9840394.32649094", referred: "referred-a" },
      { tierLevel: 2, percent: "2.00", amount: "9489226.66957106", referred: "referred-b" },
      { tierLevel: 3, percent: "0.50", amount: "6209623.32908654", referred: "referred-c" },
    ];
    for (const t of rows) {
      await repo.insertRelations([{
        referrerId: "user-1", referredId: t.referred, tierLevel: t.tierLevel, commissionPercent: t.percent,
      }]);
      await repo.insertCommission({
        referrerId: "user-1", referredId: t.referred, betId: `bet-${t.referred}`, roundId: `round-${t.referred}`,
        tierLevel: t.tierLevel, amount: t.amount,
      });
    }
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/referral/stats", headers: auth });
    expect(res.statusCode).toBe(200);
    const { totalEarned, pendingClaim, tiers: tierRows } = res.json().data;
    expect(totalEarned).toBe("25539244.32514854");
    expect(pendingClaim).toBe("25539244.32514854");
    // each tier row is a single NUMERIC value: exact as stored
    expect(tierRows.map((t: { earned: string }) => t.earned)).toEqual(rows.map((t) => t.amount));
    await app.close();
  });
});
