import Decimal from "decimal.js";
import { describe, it, expect, beforeEach } from "vitest";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { walletEnvSchema, type WalletEnv } from "../src/env.js";
import { buildWalletService, type WalletService } from "../src/app.js";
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
      if (prior.userId !== input.userId) {
        return {
          ok: false as const,
          created: false,
          code: "IDEMPOTENCY_CONFLICT",
          message: "idempotency key already used for a different user",
        };
      }
      return { ok: true as const, created: false, balance: this.balances.get(input.userId)?.toFixed(8) };
    }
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

  const buildApp = async (
    checkRg?: Parameters<typeof buildWalletService>[0]["checkRg"],
  ): Promise<WalletService> =>
    await buildWalletService({
      env,
      repo,
      redis,
      // The ledger is mandatory now: a movement that posts no journal cannot be
      // reconciled, so the service refuses rather than move money unrecorded.
      ledger: new FakeLedger(repo) as never,
      ...(checkRg ? { checkRg } : {}),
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
    expect(credit.json().data).toMatchObject({ created: true, replayed: false });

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
    expect(creditReplay.json().data).toMatchObject({ created: false, replayed: true });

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

  it("publishes wallet.updated after each movement", async () => {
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
    expect(published.some((e) => e.type === "wallet.updated" && e.payload.balance === "10")).toBe(true);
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

  it("paginates tied created_at values without skipping or repeating rows", async () => {
    const app = await buildApp();
    const wallet = await repo.createWallet(auth["x-user-id"]!);
    const shared = "2026-01-01T00:00:00.000Z";
    // Postgres ids are random, and insertion order deliberately disagrees with
    // lexicographic id order: an id-only cursor loses rows at this boundary.
    const ids = [
      "99999999-9999-4999-8999-999999999999",
      "11111111-1111-4111-8111-111111111111",
      "77777777-7777-4777-8777-777777777777",
      "22222222-2222-4222-8222-222222222222",
      "88888888-8888-4888-8888-888888888888",
    ];
    for (const id of ids) {
      repo.txs.push({
        id, walletId: wallet.id, type: "deposit", amount: "1.00000000", balanceAfter: "1.00000000",
        referenceType: "payment", referenceId: null, idempotencyKey: `tie-${id}`, createdAt: shared,
      });
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const url = `/v1/wallet/transactions?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await app.inject({ method: "GET", url, headers: auth });
      expect(res.statusCode).toBe(200);
      const data = res.json().data as { items: Array<{ id: string }>; nextCursor: string | null };
      seen.push(...data.items.map((item) => item.id));
      cursor = data.nextCursor ?? undefined;
      if (!cursor) break;
    }

    expect(seen).toEqual([...ids].sort().reverse());
    expect(new Set(seen).size).toBe(ids.length);
    await app.close();
  });

  it("rejects an id-only cursor issued before the compound cursor change", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const res = await app.inject({
      method: "GET",
      url: "/v1/wallet/transactions?cursor=11111111-1111-4111-8111-111111111111",
      headers: auth,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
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

  it("erasure closes the wallet and blocks all further movements", async () => {
    const app = await buildApp();
    await repo.createWallet(auth["x-user-id"]!);
    const credit = (key: string) => app.inject({
      method: "POST",
      url: "/internal/wallet/credit",
      headers: svc,
      payload: {
        userId: auth["x-user-id"],
        amount: "1.00",
        type: "deposit",
        referenceType: "payment",
        referenceId: "66666666-6666-4666-8666-000000000001",
        idempotencyKey: key,
      },
    });
    expect((await credit("close-1-0001")).statusCode).toBe(200);
    const closed = await app.inject({
      method: "DELETE",
      url: `/internal/users/${auth["x-user-id"]}`,
      headers: svc,
    });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().data.retained).toBe("ledger");
    const blocked = await credit("close-2-0001");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("WALLET_CLOSED");
    expect((await repo.findWalletByUser(auth["x-user-id"]!))?.balance).toBe("1");
    expect(published.some((e) => e.type === "wallet.closed")).toBe(true);
    await app.close();
  });

  const movement = {
    userId: auth["x-user-id"],
    amount: "25.00",
    referenceType: "payment",
    referenceId: "55555555-5555-4555-8555-000000000009",
    idempotencyKey: "rg-check-0001",
  };

  it("refuses a wallet credit that bypassed the gateway's responsible-gaming check", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const app = await buildApp(async (input) => {
      seen.push(input);
      return { allowed: false, code: "SELF_EXCLUDED", message: "This account is self-excluded and cannot be used." };
    });
    await repo.createWallet(auth["x-user-id"]!);
    const res = await app.inject({
      method: "POST", url: "/internal/wallet/credit", headers: svc,
      payload: { ...movement, type: "deposit", sessionId: "session-rg-0001" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("SELF_EXCLUDED");
    expect(seen).toMatchObject([{ action: "deposit", amount: "25.00", sessionId: "session-rg-0001" }]);
    const balance = await app.inject({ method: "GET", url: "/v1/wallet/balance", headers: auth });
    expect(balance.json().data.balance).toBe("0");
    await app.close();
  });

  it("still releases a payout when the player is excluded, so money is not trapped", async () => {
    const app = await buildApp(async () => ({ allowed: false, code: "SELF_EXCLUDED" }));
    await repo.createWallet(auth["x-user-id"]!);
    const res = await app.inject({
      method: "POST", url: "/internal/wallet/credit", headers: svc,
      payload: { ...movement, type: "payout", idempotencyKey: "rg-release-0001" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.balance).toBe("25");
    await app.close();
  });

  it("maps a bet debit to the play action for the last-mile check", async () => {
    const seen: string[] = [];
    const app = await buildApp(async (input) => { seen.push(input.action); return { allowed: true }; });
    await repo.createWallet(auth["x-user-id"]!);
    const credit = await app.inject({
      method: "POST", url: "/internal/wallet/credit", headers: svc,
      payload: { ...movement, type: "deposit", idempotencyKey: "rg-fund-0001" },
    });
    expect(credit.statusCode).toBe(200);
    const debit = await app.inject({
      method: "POST", url: "/internal/wallet/debit", headers: svc,
      payload: { ...movement, type: "bet", referenceType: "bet", idempotencyKey: "rg-bet-0001" },
    });
    expect(debit.statusCode).toBe(200);
    expect(seen).toEqual(["deposit", "play"]);
    await app.close();
  });

  it("health route is public and returns ok", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    await app.close();
  });
});