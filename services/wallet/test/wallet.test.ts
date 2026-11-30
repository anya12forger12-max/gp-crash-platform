import Decimal from "decimal.js";
import { describe, it, expect, beforeEach } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { walletEnvSchema, type WalletEnv } from "../src/env.js";
import { buildWalletService, type WalletService } from "../src/app.js";
import { IdempotencyConflictError } from "../src/ledger.js";
import { FakeWalletRepository } from "./fake-repo.js";

const env: WalletEnv = walletEnvSchema.parse({
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DATABASE_URL: "postgres://gp:gp_dev_password@localhost:5432/gp",
});

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

/**
 * A stand-in for the ledger, faithful on the two behaviours the service depends
 * on: it tracks a balance per player, and it refuses a repeated idempotency key
 * that names a *different* player. The second is the one that matters -- the real
 * `postMovement` checks it, and a stand-in that skipped it would let a test pass
 * against behaviour the production path would refuse.
 */
class FakeLedger {
  private readonly balances = new Map<string, Decimal>();
  readonly entries: Array<{ type: string; signed: string; ref: string; userId: string }> = [];

  constructor(private readonly repo: FakeWalletRepository) {}

  async postMovement(
    input: { userId: string; type: string; idempotencyKey: string },
    signed: Decimal,
  ) {
    const prior = this.entries.find((e) => e.ref === input.idempotencyKey);
    if (prior) {
      if (prior.userId !== input.userId || prior.signed !== signed.toFixed(8)) {
        return {
          ok: false as const,
          created: false,
          code: "IDEMPOTENCY_CONFLICT",
          message: "idempotency key already used for a different owner or amount",
        };
      }
      // A real ledger returns the stored balance_after, padded by NUMERIC. The
      // service must be the one to make it canonical on replay.
      return { ok: true as const, created: false, balance: this.balances.get(`${input.userId}:USER_MAIN`)?.toFixed(8) };
    }
    const wallet = await this.repo.findWalletByUser(input.userId);
    if (!wallet) return { ok: false as const, created: false, code: "NO_WALLET", message: "wallet not found" };
    if (wallet.erasedAt) return { ok: false as const, created: false, code: "WALLET_ERASED", message: "wallet is erased" };
    const key = `${input.userId}:USER_MAIN`;
    const next = (this.balances.get(key) ?? new Decimal(0)).plus(signed);
    if (next.lt(0)) {
      return { ok: false as const, created: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
    }
    this.balances.set(key, next);
    this.entries.push({ type: input.type, signed: signed.toFixed(8), ref: input.idempotencyKey, userId: input.userId });
    await this.repo.recordMovementRow(input.userId, input.type, signed, next, input.idempotencyKey);
    return { ok: true as const, created: true, balance: next.toFixed(8) };
  }

  async postJournal() { throw new Error("not used in these tests"); }
  async balancesForUser() { return {} as never; }
}

describe("wallet-service", () => {
  let repo: FakeWalletRepository;
  let redis: TypeRedis;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;

  beforeEach(async () => {
    repo = new FakeWalletRepository();
    redis = makeRedis();
    await redis.flushall();
    published = [];
  });

  const buildApp = async (): Promise<WalletService> =>
    await buildWalletService({
      env,
      repo,
      redis,
      // The ledger is mandatory now: a movement that posts no journal cannot be
      // reconciled, so the service refuses rather than move money unrecorded.
      ledger: new FakeLedger(repo) as never,
      publish: async (type, payload) => {
        published.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
    });

  const auth = { "x-user-id": "a1b2c3d4-0000-4000-8000-000000000001" };
  const svc = { "x-service-token": env.SERVICE_TOKEN };

  it("returns 401 on public routes without x-user-id", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/wallet/balance" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("returns 404 balance when no wallet exists yet", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
    await app.close();
  });

  it("createWallet via user.registered handler; balance reads 0", async () => {
    const app = await buildApp();
    await app.handleUserRegistered({ userId: auth["x-user-id"]! });
    const res = await app.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.balance).toBe("0");
    expect(res.json().data.currency).toBe("INR");
    await app.close();
  });

  it("rejects a malformed user.registered payload without touching the repository", async () => {
    const app = await buildApp();
    await expect(app.handleUserRegistered({ userId: "u1" })).rejects.toThrow(
      /invalid user.registered payload: userId must be a UUID/,
    );
    expect(repo.wallets).toHaveLength(0);
    await app.close();
  });

  it("accepts a valid user.registered payload", async () => {
    const app = await buildApp();
    await app.handleUserRegistered({ userId: auth["x-user-id"] });
    expect(repo.wallets).toHaveLength(1);
    expect(repo.wallets[0]!.userId).toBe(auth["x-user-id"]);
    await app.close();
  });

  it("debits then credits with idempotency; balance math is exact", async () => {
    const app = await buildApp();
    await app.handleUserRegistered({ userId: auth["x-user-id"]! });

    // credit 100.50
    const credit = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "100.50",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000004",
        idempotencyKey: "dep-1-0001",
      },
    });
    expect(credit.statusCode).toBe(200);
    expect(credit.json().data.balance).toBe("100.5");

    // replay credit — no double-count, same balance
    const creditReplay = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "100.50",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000004",
        idempotencyKey: "dep-1-0001",
      },
    });
    expect(creditReplay.statusCode).toBe(200);
    expect(creditReplay.json().data.balance).toBe("100.5");

    // debit 30.25
    const debit = await app.inject({
      method: "POST",
      url: "/internal/wallet/debit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "30.25",
        type: "bet",
        referenceType: "bet",
        referenceId: "55555555-5555-4555-8555-000000000002",
        idempotencyKey: "bet-1-0001",
      },
    });
    expect(debit.statusCode).toBe(200);
    expect(debit.json().data.balance).toBe("70.25");

    // replay debit — no double-spend
    const debitReplay = await app.inject({
      method: "POST",
      url: "/internal/wallet/debit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "30.25",
        type: "bet",
        referenceType: "bet",
        referenceId: "55555555-5555-4555-8555-000000000002",
        idempotencyKey: "bet-1-0001",
      },
    });
    expect(debitReplay.statusCode).toBe(200);
    expect(debitReplay.json().data.balance).toBe("70.25");

    const finalBalance = await app.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(finalBalance.json().data.balance).toBe("70.25");
    await app.close();
  });

  it("a replay returns the original balance_after, not the current balance, and emits no second event", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const payload = {
      userId: auth["x-user-id"],
      amount: "10.00",
      type: "deposit",
      referenceType: "payment",
      referenceId: "55555555-5555-4555-8555-000000000010",
      idempotencyKey: "replay-original-0001",
    };
    const first = await app.inject({ method: "POST", url: "/internal/wallet/credit", headers: svc, payload });
    expect(first.statusCode).toBe(200);
    // a later, unrelated movement changes the wallet
    const later = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: { ...payload, amount: "5.00", idempotencyKey: "replay-later-0001" },
    });
    expect(later.json().data.balance).toBe("15");
    published.length = 0;

    const replay = await app.inject({ method: "POST", url: "/internal/wallet/credit", headers: svc, payload });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.balance).toBe("10");
    expect(replay.json().data.entry.balanceAfter).toBe("10");
    expect(published).toEqual([]);
    await app.close();
  });

  it("rejects a replay of one key with a different amount (409 IDEMPOTENCY_CONFLICT)", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const payload = {
      userId: auth["x-user-id"],
      amount: "10.00",
      type: "adjustment",
      referenceType: "admin",
      referenceId: "55555555-5555-4555-8555-000000000011",
      idempotencyKey: "replay-amount-0001",
    };
    const first = await app.inject({ method: "POST", url: "/internal/wallet/credit", headers: svc, payload });
    expect(first.statusCode).toBe(200);
    const replay = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: { ...payload, amount: "20.00" },
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(published).toHaveLength(1);
    await app.close();
  });

  it("rejects debit with insufficient funds (422 INSUFFICIENT_FUNDS)", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const res = await app.inject({
      method: "POST",
      url: "/internal/wallet/debit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "5.00",
        type: "bet",
        referenceType: "bet",
        referenceId: "55555555-5555-4555-8555-000000000001",
        idempotencyKey: "bet-99-0001",
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INSUFFICIENT_FUNDS");
    expect(await repo.findWalletByUser(auth["x-user-id"]!)).toEqual({
      ...(await repo.findWalletByUser(auth["x-user-id"]!))!,
    });
    expect(repo.txs.length).toBe(0);
    await app.close();
  });

  it("publishes enriched wallet.updated events after credit and debit", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "10.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000006",
        idempotencyKey: "dep-2-0001",
      },
    });
    await app.inject({
      method: "POST",
      url: "/internal/wallet/debit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "2.50",
        type: "bet",
        referenceType: "bet",
        referenceId: "55555555-5555-4555-8555-000000000007",
        idempotencyKey: "bet-2-0001",
      },
    });
    expect(published.filter((e) => e.type === "wallet.updated")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          userId: auth["x-user-id"], balance: "10", direction: "credit", amount: "10.00000000", reason: "deposit",
        }),
      }),
      expect.objectContaining({
        payload: expect.objectContaining({
          userId: auth["x-user-id"], balance: "7.5", direction: "debit", amount: "2.50000000", reason: "bet",
        }),
      }),
    ]);
    await app.close();
  });

  it("publishes a bonus credit with both balances and no change to main", async () => {
    const balances = { USER_MAIN: "10.00000000", USER_BONUS: "5.00000000", ESCROW_LOCK: "0.00000000" };
    const bonusPublished: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const app = await buildWalletService({
      env,
      repo,
      redis,
      ledger: {
        postMovement: () => { throw new Error("not used"); },
        postJournal: async () => ({ entryId: "entry-1", created: true, balances }),
        balancesForUser: async () => balances,
      } as never,
      publish: async (type, payload) => {
        bonusPublished.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit-bonus",
      headers: svc,
      payload: { userId: auth["x-user-id"], amount: "5.00", rewardId: "reward-1", reason: "welcome bonus" },
    });
    expect(res.statusCode).toBe(200);
    expect(bonusPublished).toEqual([
      expect.objectContaining({
        type: "wallet.updated",
        payload: expect.objectContaining({
          userId: auth["x-user-id"], balance: "10.00000000", bonus: "5.00000000",
          direction: "credit", amount: "5.00000000", reason: "welcome bonus",
        }),
      }),
    ]);
    await app.close();
  });

  it("a replayed bonus credit returns credited 0 with the original balances and no second event", async () => {
    const balances = { USER_MAIN: "10.00000000", USER_BONUS: "5.00000000", ESCROW_LOCK: "0.00000000" };
    const bonusPublished: Array<{ type: string; payload: Record<string, unknown> }> = [];
    let posts = 0;
    const app = await buildWalletService({
      env,
      repo,
      redis,
      ledger: {
        postMovement: () => { throw new Error("not used"); },
        postJournal: async () => ({ entryId: "entry-1", created: ++posts === 1, balances }),
        balancesForUser: async () => balances,
      } as never,
      publish: async (type, payload) => {
        bonusPublished.push({ type, payload });
        return { streamKey: "events:" + type, id: "1" };
      },
    });
    const payload = { userId: auth["x-user-id"], amount: "5.00", rewardId: "replay-reward-1", reason: "welcome bonus" };
    const first = await app.inject({ method: "POST", url: "/internal/wallet/credit-bonus", headers: svc, payload });
    const replay = await app.inject({ method: "POST", url: "/internal/wallet/credit-bonus", headers: svc, payload });
    expect(first.json().data).toMatchObject({ created: true, credited: "5.00000000", balance: "10.00000000", bonus: "5.00000000" });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data).toMatchObject({ created: false, credited: "0", balance: "10.00000000", bonus: "5.00000000" });
    expect(bonusPublished).toHaveLength(1);
    await app.close();
  });

  it("a bonus replay for a different owner or amount is a 409 IDEMPOTENCY_CONFLICT", async () => {
    const app = await buildWalletService({
      env,
      repo,
      redis,
      ledger: {
        postMovement: () => { throw new Error("not used"); },
        postJournal: async () => { throw new IdempotencyConflictError(); },
        balancesForUser: async () => ({}),
      } as never,
      publish: async () => ({ streamKey: "events:wallet.updated", id: "1" }),
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit-bonus",
      headers: svc,
      payload: { userId: auth["x-user-id"], amount: "5.00", rewardId: "reward-other-owner" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    await app.close();
  });

  it("rejects internal routes without a valid service token", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: { "x-service-token": "wrong-token" },
      payload: {
        userId: auth["x-user-id"],
        amount: "10.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000005",
        idempotencyKey: "dep-3-0001",
      },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("rejects replaying an idempotency key across a different user (409 IDEMPOTENCY_CONFLICT)", async () => {
    const app = await buildApp();
    const otherUser = "f5e6d7c8-0000-4000-8000-000000000002";
    await repo.createWallet(auth["x-user-id"]!);
    await repo.createWallet(otherUser);
    await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "10.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000005",
        idempotencyKey: "dep-xuser-0001119",
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: otherUser,
        amount: "10.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000005",
        idempotencyKey: "dep-xuser-0001119",
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    await app.close();
  });

  it("lists transactions with type filter; newest first", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const movements: Array<{ type: string; amount: string; key: string }> = [
      { type: "deposit", amount: "10.00", key: "dep-10-0001" },
      { type: "bet", amount: "2.00", key: "bet-10-0001" },
      { type: "deposit", amount: "5.00", key: "dep-11-0001" },
      { type: "payout", amount: "8.00", key: "payout-10-0001" },
    ];
    for (const m of movements) {
      const isDebit = m.type === "bet";
      await app.inject({
        method: "POST",
        url: isDebit ? "/internal/wallet/debit" : "/internal/wallet/credit",
        headers: svc,
        payload: {
          userId: auth["x-user-id"],
          amount: m.amount,
          type: m.type as "bet" | "deposit" | "payout",
          referenceType: "bet",
          referenceId: "55555555-5555-4555-8555-000000000000",
          idempotencyKey: m.key,
        },
      });
    }
    const all = await app.inject({ method: "GET", url: "/v1/wallet/transactions?limit=50", headers: auth });
    expect(all.statusCode).toBe(200);
    expect(all.json().data.items.length).toBe(4);
    const filtered = await app.inject({ method: "GET", url: "/v1/wallet/transactions?limit=50&type=deposit", headers: auth });
    const depItems = filtered.json().data.items as Array<{ type: string }>;
    expect(depItems.length).toBe(2);
    expect(depItems.every((i) => i.type === "deposit")).toBe(true);
    await app.close();
  });

  it("listTransactions returns a nextCursor on the second page", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    for (let i = 0; i < 5; i++) {
      await app.inject({
        method: "POST",
        url: "/internal/wallet/credit",
        headers: svc,
        payload: {
          userId: auth["x-user-id"],
          amount: "1.00",
          type: "deposit",
          referenceType: "payment",
          referenceId: "55555555-5555-4555-8555-000000000003",
          idempotencyKey: `dep-page-${i}-0001`,
        },
      });
    }
    const page1 = await app.inject({ method: "GET", url: "/v1/wallet/transactions?limit=2", headers: auth });
    const body1 = page1.json().data as { items: unknown[]; nextCursor: string | null };
    expect(body1.items.length).toBe(2);
    expect(body1.nextCursor).toBeTruthy();
    const page2 = await app.inject({
      method: "GET",
      url: `/v1/wallet/transactions?limit=2&cursor=${encodeURIComponent(body1.nextCursor!)}`,
      headers: auth,
    });
    const body2 = page2.json().data as { items: unknown[]; nextCursor: string | null };
    expect(body2.items.length).toBe(2);
    expect(body2.nextCursor).toBeTruthy();
    await app.close();
  });

  it("paginates many transactions in one millisecond without skipping or repeating", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    for (let i = 0; i < 6; i++) {
      await app.inject({
        method: "POST",
        url: "/internal/wallet/credit",
        headers: svc,
        payload: {
          userId: auth["x-user-id"],
          amount: "1.00",
          type: "deposit",
          referenceType: "payment",
          referenceId: "55555555-5555-4555-8555-000000000004",
          idempotencyKey: `dep-same-ms-${i}-0001`,
        },
      });
    }
    // Force the tie that broke the old `id < cursor` pagination: every row has
    // the same created_at, so id must break the tie in both ORDER BY and cursor.
    const stamp = "2026-01-01T00:00:00.000Z";
    for (const tx of repo.txs) tx.createdAt = stamp;

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const res = await app.inject({ method: "GET", url: `/v1/wallet/transactions?limit=2${suffix}`, headers: auth });
      expect(res.statusCode).toBe(200);
      const body = res.json().data as { items: Array<{ id: string }>; nextCursor: string | null };
      seen.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    expect(seen).toEqual(repo.txs.map((tx) => tx.id).reverse());

    const bad = await app.inject({ method: "GET", url: "/v1/wallet/transactions?cursor=garbage", headers: auth });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("looks up a transaction by idempotency key for internal failure recovery", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "7.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000006",
        idempotencyKey: "recovery-lookup-key-0001",
      },
    });

    const found = await app.inject({
      method: "GET",
      url: "/internal/wallet/idempotency/recovery-lookup-key-0001",
      headers: svc,
    });
    expect(found.statusCode).toBe(200);
    expect(found.json().data.found).toBe(true);
    expect(found.json().data.entry).toMatchObject({ idempotencyKey: "recovery-lookup-key-0001" });

    const missing = await app.inject({
      method: "GET",
      url: "/internal/wallet/idempotency/never-used-key-0001",
      headers: svc,
    });
    expect(missing.json().data).toEqual({ found: false, entry: null });

    const empty = await app.inject({ method: "GET", url: "/internal/wallet/idempotency", headers: svc });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe("VALIDATION_ERROR");
    const blank = await app.inject({ method: "GET", url: "/internal/wallet/idempotency/%20", headers: svc });
    expect(blank.statusCode).toBe(400);
    const denied = await app.inject({
      method: "GET",
      url: "/internal/wallet/idempotency/recovery-lookup-key-0001",
    });
    expect(denied.statusCode).toBe(401);
    await app.close();
  });

  it("internal /internal/wallet/:userId returns wallet and transactions", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const res = await app.inject({ method: "GET", url: `/internal/wallet/${auth["x-user-id"]}`, headers: svc });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.wallet.userId).toBe(auth["x-user-id"]);
    const txs = await app.inject({ method: "GET", url: `/internal/wallet/${auth["x-user-id"]}/transactions?limit=10`, headers: svc });
    expect(txs.statusCode).toBe(200);
    expect(txs.json().data.items).toEqual([]);
    await app.close();
  });

  it("health route is public and returns ok", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    await app.close();
  });

  it("erasure closes the wallet durably, preserves ledger rows, and blocks new movements", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "12.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000099",
        idempotencyKey: "erase-credit-0001",
      },
    });

    const erase = await app.inject({ method: "DELETE", url: `/internal/users/${auth["x-user-id"]}`, headers: svc });
    expect(erase.statusCode).toBe(200);
    expect(erase.json().data).toMatchObject({ ok: true, retained: "ledger", erased: true, alreadyErased: false });

    const wallet = await repo.findWalletByUser(auth["x-user-id"]!);
    expect(wallet?.erasedAt).toBeTruthy();
    expect(repo.txs).toHaveLength(1);

    const debit = await app.inject({
      method: "POST",
      url: "/internal/wallet/debit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "1.00",
        type: "bet",
        referenceType: "bet",
        referenceId: "55555555-5555-4555-8555-000000000098",
        idempotencyKey: "erase-debit-0001",
      },
    });
    expect(debit.statusCode).toBe(403);
    expect(debit.json().error.code).toBe("FORBIDDEN");
    expect(repo.txs).toHaveLength(1);

    const credit = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "1.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000097",
        idempotencyKey: "erase-credit-0002",
      },
    });
    expect(credit.statusCode).toBe(403);
    expect(credit.json().error.code).toBe("FORBIDDEN");

    const bonus = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit-bonus",
      headers: svc,
      payload: { userId: auth["x-user-id"], amount: "1.00", rewardId: "reward-erased", reason: "bonus" },
    });
    expect(bonus.statusCode).toBe(403);
    expect(bonus.json().error.code).toBe("FORBIDDEN");
    await app.close();
  });

  it("rejects numeric, float, and exponent money ingress and normalises valid amounts to 8dp", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const bad = [
      { amount: 1 as unknown as string, label: "number" },
      { amount: 1.2 as unknown as string, label: "numeric-float" },
      { amount: "1e3", label: "exponent" },
      { amount: "1E-2", label: "exponent-neg" },
      { amount: "-1", label: "negative" },
      { amount: "NaN", label: "nan" },
    ];
    for (const [i, c] of bad.entries()) {
      const res = await app.inject({
        method: "POST",
        url: "/internal/wallet/credit",
        headers: svc,
        payload: {
          userId: auth["x-user-id"],
          amount: c.amount,
          type: "deposit",
          referenceType: "payment",
          referenceId: "55555555-5555-4555-8555-000000000090",
          idempotencyKey: `bad-money-${i}`,
        },
      });
      expect(res.statusCode, c.label).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }

    const ok = await app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "1.23000000",
        type: "deposit",
        referenceType: "payment",
        referenceId: "55555555-5555-4555-8555-000000000091",
        idempotencyKey: "good-money-8dp",
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.entry.amount).toBe("1.23");
    expect(ok.json().data.entry.balanceAfter).toBe("1.23");
    await app.close();
  });
});