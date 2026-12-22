import { describe, it, expect, beforeEach } from "vitest";
import Decimal from "decimal.js";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { aviatorSignature, aviatorWalletResponseSchema, toDecimal } from "@gp/shared-types";
import { walletEnvSchema, type WalletEnv } from "../src/env.js";
import { buildWalletService, type WalletService } from "../src/app.js";
import { FakeWalletRepository } from "./fake-repo.js";

const SECRET = "0123456789abcdef0123456789abcdef";
const PLAYER = "a1b2c3d4-0000-4000-8000-000000000001";
const BET = "55555555-5555-4555-8555-000000000002";
const ROUND = "55555555-5555-4555-8555-000000000003";

const baseEnv = {
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  DATABASE_URL: "postgres://gp:gp_dev_password@localhost:5432/gp",
  LOG_LEVEL: "silent",
};
const signedEnv: WalletEnv = walletEnvSchema.parse({ ...baseEnv, OPERATOR_WEBHOOK_SECRET: SECRET });

function makeRedis(): TypeRedis {
  return new RedisMock() as unknown as TypeRedis;
}

/**
 * Stand-in for the double-entry ledger: it tracks exact balances, refuses a
 * conflicting replay and writes the wallet transaction row the routes read
 * through `repo`, just like DoubleEntryLedger.postMovement does.
 */
class FakeLedger {
  readonly entries: Array<{ userId: string; type: string; signed: string; key: string }> = [];
  private readonly balances = new Map<string, Decimal>();

  constructor(private readonly repo: FakeWalletRepository) {}

  async postMovement(
    input: {
      userId: string;
      type: string;
      idempotencyKey: string;
      referenceType?: string;
      referenceId?: string | null;
    },
    signed: Decimal,
  ) {
    const prior = this.entries.find((e) => e.key === input.idempotencyKey);
    if (prior) {
      if (prior.userId !== input.userId) {
        return { ok: false as const, created: false, code: "IDEMPOTENCY_CONFLICT", message: "key used by another user" };
      }
      return { ok: true as const, created: false, balance: this.balances.get(input.userId)?.toFixed(8) ?? "0.00000000" };
    }
    const wallet = await this.repo.findWalletByUser(input.userId);
    const next = (this.balances.get(input.userId) ?? toDecimal(wallet?.balance ?? "0")).plus(signed);
    if (next.lt(0)) {
      return { ok: false as const, created: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
    }
    this.balances.set(input.userId, next);
    this.entries.push({ userId: input.userId, type: input.type, signed: signed.toFixed(8), key: input.idempotencyKey });
    await this.repo.recordMovementRow(
      input.userId, input.type, signed, next, input.idempotencyKey, input.referenceType ?? "bet", input.referenceId ?? null,
    );
    return { ok: true as const, created: true, balance: next.toFixed(8) };
  }

  async postJournal(): Promise<never> { throw new Error("not used in these tests"); }
  async balancesForUser(): Promise<Record<string, string>> { return {}; }
}

function headersFor(raw: string, opts: { timestamp?: string; secret?: string } = {}): Record<string, string> {
  const timestamp = opts.timestamp ?? String(Date.now());
  return {
    "content-type": "application/json",
    "x-timestamp": timestamp,
    "x-signature": aviatorSignature(raw, timestamp, opts.secret ?? SECRET),
    "x-request-id": "req-aviator-test",
  };
}

async function post(app: WalletService, url: string, body: unknown, space = 2) {
  const raw = JSON.stringify(body, null, space);
  return app.inject({ method: "POST", url, payload: raw, headers: headersFor(raw) });
}

describe("signed operator wallet adapter", () => {
  let repo: FakeWalletRepository;
  let redis: TypeRedis;

  const buildApp = async (env: WalletEnv = signedEnv): Promise<WalletService> =>
    buildWalletService({
      env,
      repo,
      redis,
      ledger: new FakeLedger(repo) as never,
      publish: async () => ({ streamKey: "events:wallet.updated", id: "1" }),
    });

  beforeEach(async () => {
    repo = new FakeWalletRepository();
    redis = makeRedis();
    await redis.flushall();
  });

  it("returns an 8dp AviatorWalletResponse for a valid signed balance call", async () => {
    const wallet = await repo.createWallet(PLAYER);
    wallet.balance = "12.34000000";
    const app = await buildApp();

    const res = await post(app, "/v1/operator/wallet/balance", {
      txId: "bal-0001", playerId: PLAYER, currency: "COIN",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "OK", txId: "bal-0001", balance: "12.34000000" });
    expect(aviatorWalletResponseSchema.safeParse(res.json()).success).toBe(true);
    await app.close();
  });

  it("applies signed credit and debit through move() with deterministic keys and journal references", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();

    const credit = await post(app, "/v1/operator/wallet/credit", {
      txId: "credit-0001", playerId: PLAYER, betId: BET, amount: "100.00", currency: "COIN",
    });
    expect(credit.statusCode).toBe(200);
    expect(credit.json()).toEqual({ status: "OK", txId: "credit-0001", balance: "100.00000000" });

    const debit = await post(app, "/v1/operator/wallet/debit", {
      txId: "debit-0001", playerId: PLAYER, roundId: ROUND, amount: "25.50", currency: "COIN",
    });
    expect(debit.statusCode).toBe(200);
    expect(debit.json()).toEqual({ status: "OK", txId: "debit-0001", balance: "74.50000000" });

    const creditEntry = await repo.getTransactionByIdempotencyKey("aviator:credit-0001");
    expect(creditEntry).toMatchObject({ type: "payout", referenceType: "bet", referenceId: BET, amount: "100" });
    const debitEntry = await repo.getTransactionByIdempotencyKey("aviator:debit-0001");
    expect(debitEntry).toMatchObject({ type: "bet", referenceType: "bet", referenceId: ROUND, amount: "-25.5" });
    await app.close();
  });

  it("rejects a signature over different bytes even when the JSON is semantically identical", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    const payload = { txId: "ws-0001", playerId: PLAYER, betId: BET, amount: "10.00", currency: "COIN" };
    const compact = JSON.stringify(payload);
    const pretty = JSON.stringify(payload, null, 2);

    const res = await app.inject({
      method: "POST",
      url: "/v1/operator/wallet/debit",
      payload: pretty,
      headers: headersFor(compact),
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toMatchObject({ code: "UNAUTHORIZED", platformCode: "UNAUTHORIZED" });
    expect(res.json().request_id).toBe("req-aviator-test");
    expect(repo.txs).toHaveLength(0);
    await app.close();
  });

  it("mints a non-empty requestId for a direct call without the gateway header", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    const payload = JSON.stringify({ txId: "ws-0002", playerId: PLAYER, betId: BET, amount: "10.00", currency: "COIN" });
    const headers = headersFor(payload) as Record<string, string>;
    delete headers["x-request-id"];
    headers["x-signature"] = "deadbeef";

    const res = await app.inject({ method: "POST", url: "/v1/operator/wallet/debit", payload, headers });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.requestId).toEqual(expect.any(String));
    expect(res.json().error.requestId.length).toBeGreaterThan(0);
    expect(res.json().error.requestId).toBe(res.json().request_id);
    await app.close();
  });

  it("rejects a stale timestamp outside the five-minute tolerance", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    const raw = JSON.stringify({ txId: "stale-0001", playerId: PLAYER, currency: "COIN" });
    const stale = String(Date.now() - 6 * 60 * 1000);

    const res = await app.inject({
      method: "POST",
      url: "/v1/operator/wallet/balance",
      payload: raw,
      headers: headersFor(raw, { timestamp: stale }),
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("fails closed with 503 when the operator webhook secret is absent", async () => {
    const app = await buildApp(walletEnvSchema.parse(baseEnv));
    const res = await post(app, "/v1/operator/wallet/balance", {
      txId: "nosecret-0001", playerId: PLAYER, currency: "COIN",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: "operator webhook secret is not configured",
      platformCode: "SERVICE_UNAVAILABLE",
    });
    await app.close();
  });

  it("returns the same INSUFFICIENT_FUNDS error on replay without ever recording a movement", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    const payload = { txId: "low-0001", playerId: PLAYER, betId: BET, amount: "10.00", currency: "COIN" };

    const first = await post(app, "/v1/operator/wallet/debit", payload);
    expect(first.statusCode).toBe(402);
    expect(first.json().error).toMatchObject({ code: "INSUFFICIENT_FUNDS", platformCode: "INSUFFICIENT_FUNDS" });

    const replay = await post(app, "/v1/operator/wallet/debit", payload);
    expect(replay.statusCode).toBe(402);
    expect(replay.json()).toEqual(first.json());
    expect(repo.txs).toHaveLength(0);
    expect((await repo.findWalletByUser(PLAYER))?.balance).toBe("0");
    await app.close();
  });

  it("rolls back a known debit and replays without a second movement", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    await post(app, "/v1/operator/wallet/credit", {
      txId: "fund-0001", playerId: PLAYER, betId: BET, amount: "100.00", currency: "COIN",
    });
    await post(app, "/v1/operator/wallet/debit", {
      txId: "bet-0001", playerId: PLAYER, betId: BET, amount: "25.00", currency: "COIN",
    });
    const rollback = { txId: "rb-0001", originalTxId: "bet-0001", reason: "operator reversal" };

    const first = await post(app, "/v1/operator/wallet/rollback", rollback);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ status: "OK", txId: "rb-0001", balance: "100.00000000" });
    expect(aviatorWalletResponseSchema.safeParse(first.json()).success).toBe(true);

    const refund = await repo.getTransactionByIdempotencyKey("aviator-rollback:bet-0001");
    expect(refund).toMatchObject({ type: "bet_refund", amount: "25" });

    const replay = await post(app, "/v1/operator/wallet/rollback", rollback);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(repo.txs.filter((t) => t.idempotencyKey === "aviator-rollback:bet-0001")).toHaveLength(1);

    // A different rollback txId naming the SAME debit must not credit twice.
    const second = await post(app, "/v1/operator/wallet/rollback", {
      txId: "rb-0001-b", originalTxId: "bet-0001", reason: "replay with fresh txId",
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ status: "OK", txId: "rb-0001-b", balance: "100.00000000" });
    expect(repo.txs.filter((t) => t.type === "bet_refund")).toHaveLength(1);
    expect((await repo.findWalletByUser(PLAYER))?.balance).toBe("100");
    await app.close();
  });

  it("rolls back an unknown debit and blocks that debit from being applied later", async () => {
    await repo.createWallet(PLAYER);
    const app = await buildApp();
    const rollback = { txId: "rb-0002", originalTxId: "late-0001", reason: "late debit guard" };

    const first = await post(app, "/v1/operator/wallet/rollback", rollback);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ status: "OK", txId: "rb-0002", balance: "0.00000000" });

    const late = await post(app, "/v1/operator/wallet/debit", {
      txId: "late-0001", playerId: PLAYER, betId: BET, amount: "5.00", currency: "COIN",
    });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toMatchObject({ code: "IDEMPOTENCY_CONFLICT", platformCode: "IDEMPOTENCY_CONFLICT" });

    const replay = await post(app, "/v1/operator/wallet/rollback", rollback);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());

    const tombstone = await repo.getTransactionByIdempotencyKey("aviator:late-0001");
    expect(tombstone).toMatchObject({ type: "bet_refund", amount: "0" });
    expect(repo.txs.filter((t) => t.idempotencyKey === "aviator:late-0001")).toHaveLength(1);
    await app.close();
  });

  it("rejects a conflicting payload on an already used txId", async () => {
    const wallet = await repo.createWallet(PLAYER);
    wallet.balance = "50";
    const app = await buildApp();

    const first = await post(app, "/v1/operator/wallet/debit", {
      txId: "dupe-0001", playerId: PLAYER, betId: BET, amount: "10.00", currency: "COIN",
    });
    expect(first.statusCode).toBe(200);

    const conflict = await post(app, "/v1/operator/wallet/credit", {
      txId: "dupe-0001", playerId: PLAYER, betId: BET, amount: "20.00", currency: "COIN",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(repo.txs).toHaveLength(1);
    await app.close();
  });

  it("replays a movement from the repository after a process restart", async () => {
    const wallet = await repo.createWallet(PLAYER);
    wallet.balance = "50";
    const payload = { txId: "restart-0001", playerId: PLAYER, betId: BET, amount: "10.00", currency: "COIN" };

    const firstApp = await buildApp();
    expect((await post(firstApp, "/v1/operator/wallet/debit", payload)).json().balance).toBe("40.00000000");
    await firstApp.close();

    const secondApp = await buildApp();
    const replay = await post(secondApp, "/v1/operator/wallet/debit", payload);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ status: "OK", txId: "restart-0001", balance: "40.00000000" });
    expect(repo.txs).toHaveLength(1);
    await secondApp.close();
  });
});
