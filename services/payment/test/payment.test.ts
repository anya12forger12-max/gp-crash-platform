import { describe, it, expect, beforeEach } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { paymentEnvSchema, confirmationRequirements, type PaymentEnv } from "../src/env.js";
import { buildPaymentService } from "../src/app.js";
import { PgPaymentRepository, type PaymentRow } from "../src/repo.js";
import { FakePaymentRepository } from "./fake-repo.js";
import {
  deriveDepositAddress,
  isFullyConfirmed,
  isPositiveAmount,
  normaliseAmount,
  resolveFiatProvider,
  resolveNetwork,
  verifyWebhookSignature,
  withdrawalStatus,
  withdrawalReversalKey,
} from "../src/payment.js";
import { processReversalOutbox } from "../src/reversal.js";

const CRYPTO_SECRET = "crypto-provider-hmac-secret-1";
const FIAT_SECRET = "fiat-provider-hmac-secret-12";

const env: PaymentEnv = paymentEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  CRYPTO_CONFIRMATIONS: "BTC:3,TRX:20",
  WITHDRAW_REVIEW_THRESHOLD: "1000",
  CRYPTO_WEBHOOK_SECRET: CRYPTO_SECRET,
  FIAT_WEBHOOK_SECRET: FIAT_SECRET,
  WALLET_URL: "http://wallet:3002",
  PAYOUT_API_URL: "http://payout:3011/internal/payouts",
});

describe("payment rules", () => {
  it("uses the prompt's confirmation depths, overridable per env", () => {
    expect(confirmationRequirements("BTC:3,ETH:12,TRC20:20,SOL:31")).toEqual({ BTC: 3, ETH: 12, TRC20: 20, SOL: 31 });
    // "TRX" in the config resolves onto the canonical TRC20 key
    expect(confirmationRequirements("TRX:20").TRC20).toBe(20);
    const custom = confirmationRequirements("BTC:6");
    expect(custom.BTC).toBe(6);
    expect(custom.ETH).toBe(12); // default preserved
    // junk is ignored rather than producing NaN
    expect(confirmationRequirements("BTC:abc").BTC).toBe(3);
  });

  it("credits only at or above the required depth", () => {
    const req = confirmationRequirements("TRC20:20");
    expect(isFullyConfirmed(19, "TRC20", req)).toBe(false);
    expect(isFullyConfirmed(20, "TRC20", req)).toBe(true);
    // the provider's "TRX" spelling must be understood too
    expect(isFullyConfirmed(19, "TRX", req)).toBe(false);
    expect(isFullyConfirmed(20, "TRX", req)).toBe(true);
    // unknown network falls back to 3 rather than crediting at 0
    expect(isFullyConfirmed(2, "XYZ", req)).toBe(false);
    expect(isFullyConfirmed(3, "XYZ", req)).toBe(true);
  });

  it("holds large withdrawals for approval and auto-approves small ones", () => {
    expect(withdrawalStatus("1000", "1000")).toBe("awaiting_approval"); // at threshold
    expect(withdrawalStatus("999.99", "1000")).toBe("approved");
    expect(withdrawalStatus("0", "1000")).toBe("failed");
    expect(withdrawalStatus("nonsense", "1000")).toBe("failed");
  });

  it("normalises amounts to 8dp strings and rejects non-positive", () => {
    expect(normaliseAmount("12.5")).toBe("12.50000000");
    expect(normaliseAmount("0.000000019")).toBe("0.00000001"); // ROUND_DOWN
    expect(isPositiveAmount("0.00000001")).toBe(true);
    expect(isPositiveAmount("0")).toBe(false);
    expect(isPositiveAmount("-5")).toBe(false);
    expect(isPositiveAmount("abc")).toBe(false);
  });

  it("only accepts known coin/network pairs", () => {
    expect(resolveNetwork("usdt", "trc20")).toEqual({ coin: "USDT", network: "TRC20" });
    // USDT is not on BTC
    expect(resolveNetwork("USDT", "BTC")).toBeNull();
    expect(resolveNetwork("XYZ", "XYZ")).toBeNull();
  });

  it("only accepts known fiat checkout providers", () => {
    expect(resolveFiatProvider("p2p")).toBe("p2p");
    expect(resolveFiatProvider("upi")).toBe("upi");
    expect(resolveFiatProvider(undefined)).toBeNull();
    // these would change the hostname of the redirect we hand to the client
    expect(resolveFiatProvider("evil.com/x")).toBeNull();
    expect(resolveFiatProvider("p2p.attacker.test/@x")).toBeNull();
  });

  it("derives a stable, network-scoped address that hides the user id", () => {
    const a = deriveDepositAddress("user-1", "BTC", "BTC", 0, "seed");
    const b = deriveDepositAddress("user-1", "BTC", "BTC", 0, "seed");
    const c = deriveDepositAddress("user-1", "BTC", "BTC", 1, "seed");
    const d = deriveDepositAddress("user-2", "BTC", "BTC", 0, "seed");
    expect(a).toBe(b); // stable
    expect(a).not.toBe(c); // unique per derivation index
    expect(a).not.toBe(d); // unique per user
    expect(a.startsWith("bc1q")).toBe(true);
    expect(a).not.toContain("user-1");
    expect(deriveDepositAddress("user-1", "USDT", "TRC20", 0, "seed").startsWith("T")).toBe(true);
  });

  it("verifies webhook signatures in constant time and rejects tampering", () => {
    const body = JSON.stringify({ eventId: "e1", amount: "10" });
    const good = createHmac("sha256", CRYPTO_SECRET).update(body).digest("hex");
    expect(verifyWebhookSignature(body, good, CRYPTO_SECRET)).toBe(true);
    expect(verifyWebhookSignature(body, good.toUpperCase(), CRYPTO_SECRET)).toBe(true);
    expect(verifyWebhookSignature(body, "deadbeef", CRYPTO_SECRET)).toBe(false);
    expect(verifyWebhookSignature(`${body} `, good, CRYPTO_SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, good, undefined)).toBe(false);
  });
});

describe("payment service HTTP", () => {
  let repo: FakePaymentRepository;
  let credits: Array<{ userId: string; amount: string; idempotencyKey: string }> & { fail?: boolean };
  let debits: Array<{ userId: string; amount: string; idempotencyKey: string }> & { fail?: boolean };
  let payouts: Array<{ paymentId: string; idempotencyKey: string; amount: string }> & { fail?: boolean };
  let walletBalance: string;
  let balanceLookupFails: boolean;
  const user = { "x-user-id": "user-1" };
  const service = { "x-service-token": env.SERVICE_TOKEN };

  beforeEach(() => {
    repo = new FakePaymentRepository();
    credits = [];
    credits.fail = false;
    debits = [];
    debits.fail = false;
    payouts = [];
    payouts.fail = false;
    walletBalance = "10000.00000000";
    balanceLookupFails = false;
  });

  const build = (wallet: boolean = true, envOverride: PaymentEnv = env) => {
    // Model Wallet's own idempotency ledger: a key that committed once is a
    // no-op on replay even when the caller receives another 2xx response.
    const paidCreditKeys = new Set<string>();
    return buildPaymentService({
      env: envOverride,
      repo,
      // keep the suite off the network: the rate limiter must not need a real Redis
      redis: new RedisMock() as unknown as TypeRedis,
      wallet: wallet
        ? {
            credit: async (input) => {
                if (!paidCreditKeys.has(input.idempotencyKey)) {
                  credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
                  if (!credits.fail) paidCreditKeys.add(input.idempotencyKey);
                }
                return !credits.fail;
              },
            // risk scoring needs the real balance; a failed read must fail the withdrawal
            getBalance: async (_userId: string) => {
                if (balanceLookupFails) throw new Error("wallet unavailable");
                return walletBalance;
              },
            // withdrawals have to be able to take the money: without this the service had no
            // way to charge one, so an approved withdrawal left the balance untouched
            debit: async (input) => {
                debits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
                return debits.fail ? { ok: false, code: "INSUFFICIENT_FUNDS" } : { ok: true };
              },
          }
        : null,
      payout: {
        send: async (input) => {
          payouts.push({ paymentId: input.paymentId, idempotencyKey: input.idempotencyKey, amount: input.amount });
          return payouts.fail
            ? { ok: false, code: "PAYOUT_FAILED", message: "provider declined" }
            : { ok: true, providerRef: `provider-${input.paymentId}` };
        },
      },
      addressSeed: "test-seed",
    });
  };

  const sign = (body: unknown, secret: string) =>
    createHmac("sha256", secret).update(JSON.stringify(body)).digest("hex");

  /** Seed history with an explicit timestamp so the 24h/30d windows are testable. */
  const seedPayment = (row: Pick<PaymentRow, "direction" | "amount" | "status" | "createdAt">) => {
    const now = new Date().toISOString();
    repo.payments.push({
      id: randomUUID(),
      userId: user["x-user-id"],
      method: "crypto",
      currency: "USDT",
      provider: "crypto",
      providerRef: null,
      cryptoAddress: null,
      txHash: null,
      confirmations: 0,
      destination: null,
      reviewedBy: null,
      firstApproverId: null,
      secondApproverId: null,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      updatedAt: now,
      ...row,
    });
  };

  it("issues a unique deposit address per request", async () => {
    const app = await build();
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const b = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    expect(a.statusCode).toBe(201);
    const first = a.json().data;
    expect(first.qrData).toBe(`USDT:TRC20:${first.address}`);
    expect(first.requiredConfirmations).toBe(20);
    // a second deposit must get its own address, not reuse the first
    expect(b.json().data.address).not.toBe(first.address);
    await app.close();
  });

  it("rejects an unsupported coin/network pair", async () => {
    const app = await build();
    const res = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "BTC" } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("never builds a checkout URL from an arbitrary provider", async () => {
    const app = await build();
    const hostile = await app.inject({
      method: "POST",
      url: "/v1/payments/deposit/fiat",
      headers: user,
      payload: { amount: "100", provider: "evil.com/x" },
    });
    expect(hostile.statusCode).toBe(400);

    const valid = await app.inject({
      method: "POST",
      url: "/v1/payments/deposit/fiat",
      headers: user,
      payload: { amount: "100", provider: "upi" },
    });
    expect(valid.statusCode).toBe(201);
    expect(new URL(valid.json().data.redirectUrl).hostname).toBe("pay.upi.example");
    await app.close();
  });

  it("replays a retried deposit instead of minting a second payment", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "dep-1" };
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const b = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    expect(a.json().data.paymentId).toBe(b.json().data.paymentId);
    expect(repo.payments).toHaveLength(1);
    await app.close();
  });

  it("returns the original deposit address on replay", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "dep-addr-1" };
    // Simulate a client that lost the first response but kept the key.
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const b = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    expect(b.statusCode).toBe(201);
    expect(b.json().data.address).toBe(a.json().data.address);
    expect(b.json().data.qrData).toBe(a.json().data.qrData);
    expect(repo.payments).toHaveLength(1);
    expect(repo.addresses).toHaveLength(1);
    await app.close();
  });

  it("returns IDEMPOTENCY_CONFLICT when a key is reused by another owner", async () => {
    const app = await build();
    const key = randomUUID();
    const first = await app.inject({
      method: "POST", url: "/v1/payments/deposit/fiat", headers: { ...user, "Idempotency-Key": key },
      payload: { amount: "100", provider: "upi" },
    });
    const replay = await app.inject({
      method: "POST", url: "/v1/payments/deposit/fiat", headers: { "x-user-id": "user-2", "Idempotency-Key": key },
      payload: { amount: "100", provider: "upi" },
    });
    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(repo.payments).toHaveLength(1);
    await app.close();
  });

  it("rejects a withdrawal replay whose amount or destination changed", async () => {
    const app = await build();
    const key = randomUUID();
    const headers = { ...user, "Idempotency-Key": key };
    const first = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    const changedAmount = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers,
      payload: { method: "crypto", amount: "60", destination: { address: "TXYZ" } },
    });
    const changedDestination = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers,
      payload: { method: "crypto", amount: "50", destination: { address: "OTHER" } },
    });
    expect(first.statusCode).toBe(201);
    expect(changedAmount.statusCode).toBe(409);
    expect(changedDestination.statusCode).toBe(409);
    expect(changedAmount.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(repo.payments).toHaveLength(1);
    expect(debits).toHaveLength(1);
    expect(payouts).toHaveLength(1);
    await app.close();
  });

  it("rejects non-canonical money at HTTP ingress", async () => {
    const app = await build();
    for (const amount of ["1e13", "1.000000009", "abc"]) {
      const res = await app.inject({
        method: "POST", url: "/v1/payments/deposit/fiat", headers: user,
        payload: { amount, provider: "upi" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
    expect(repo.payments).toHaveLength(0);
    await app.close();
  });

  it("returns the persisted address and matching QR on a same-key crypto replay", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "deposit-replay-key" };
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const b = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().data).toMatchObject({
      paymentId: b.json().data.paymentId,
      address: b.json().data.address,
      qrData: b.json().data.qrData,
    });
    expect(b.json().data.qrData).toBe(`USDT:TRC20:${b.json().data.address}`);
    expect(repo.addresses).toHaveLength(1);
    expect((await repo.findById(a.json().data.paymentId))?.cryptoAddress).toBe(a.json().data.address);
    await app.close();
  });

  it("returns one address for concurrent same-key crypto requests", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "deposit-concurrent-key" };
    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload }),
      app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload }),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().data.paymentId).toBe(b.json().data.paymentId);
    expect(a.json().data.address).toBe(b.json().data.address);
    expect(a.json().data.qrData).toBe(b.json().data.qrData);
    expect(repo.addresses).toHaveLength(1);
    await app.close();
  });

  it("credits once when a webhook arrives for a replayed deposit address", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "deposit-webhook-replay" };
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const replay = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const address = a.json().data.address;
    expect(replay.json().data.address).toBe(address);
    const event = { eventId: "evt-replay-1", paymentId: a.json().data.paymentId, amount: "12", confirmations: 20, network: "TRX", txHash: "0x replayed", address };
    const first = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) }, payload: event,
    });
    expect(first.json().data).toMatchObject({ processed: true, credited: true });
    const repeated = { ...event, eventId: "evt-replay-2" };
    const redelivery = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(repeated, CRYPTO_SECRET) }, payload: repeated,
    });
    // A redelivery is retried but the wallet key is the payment id, so the
    // second credit is a no-op at Wallet rather than a second balance change.
    expect(redelivery.json().data).toMatchObject({ processed: true, credited: true });
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amount).toBe("12.00000000");
    await app.close();
  });

  it("does NOT credit the wallet below the confirmation threshold", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const paymentId = dep.json().data.paymentId;
    const event = { eventId: "evt-1", paymentId, amount: "25", confirmations: 3, network: "TRX", txHash: "0xabc" };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ processed: true, credited: false });
    expect(credits).toHaveLength(0);
    expect((await repo.findById(paymentId))?.status).toBe("pending");
    await app.close();
  });

  it("requires an RG endpoint in production so deposits cannot bypass the recheck", () => {
    expect(paymentEnvSchema.safeParse({ ...env, NODE_ENV: "production" }).success).toBe(false);
    expect(paymentEnvSchema.safeParse({ ...env, NODE_ENV: "staging" }).success).toBe(false);
    expect(paymentEnvSchema.safeParse({ ...env, NODE_ENV: "production", RESPONSIBLE_GAMING_URL: "http://rg:3012" }).success).toBe(true);
  });

  it("credits the wallet exactly once at the required depth", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const paymentId = dep.json().data.paymentId;
    const event = { eventId: "evt-2", paymentId, amount: "25", confirmations: 20, network: "TRX", txHash: "0xdef" };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect(res.json().data).toMatchObject({ processed: true, credited: true });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amount).toBe("25.00000000");
    expect(credits[0]!.idempotencyKey).toBe(`deposit:${paymentId}`);
    expect((await repo.findById(paymentId))?.status).toBe("confirmed");

    // the provider retries the same event id: must not credit again
    const retry = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect(retry.json().data).toMatchObject({ processed: false, reason: "duplicate_event" });
    expect(credits).toHaveLength(1);
    await app.close();
  });

  it("fail-closes a production deposit credit when no RG checker is configured", async () => {
    // The schema normally prevents this env from booting; forcing it here proves
    // the runtime control also refuses to mint balance if the check disappears.
    const productionEnv: PaymentEnv = { ...env, NODE_ENV: "production", RESPONSIBLE_GAMING_URL: undefined };
    const app = await build(true, productionEnv);
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" } });
    const paymentId = dep.json().data.paymentId;
    const event = { eventId: "evt-rg-prod", paymentId, amount: "0.5", confirmations: 3, network: "BTC" };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) }, payload: event,
    });
    expect(res.json().data).toMatchObject({ processed: true, credited: false, reason: "responsible_gaming" });
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("returns the standard error envelope on a rate-limit response", async () => {
    const limitedEnv: PaymentEnv = { ...env, RATELIMIT_MAX_REQUESTS: 2 };
    const app = await build(true, limitedEnv);
    const payload = { coin: "BTC", network: "BTC", idempotencyKey: "rate-limit-probe" };
    // ioredis-mock shares its store between instances, so isolate this counter
    // behind a unique peer address rather than inheriting the suite's traffic.
    const remoteAddress = "198.51.100.77";
    const first = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload, remoteAddress });
    const second = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload, remoteAddress });
    const third = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload, remoteAddress });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(third.statusCode).toBe(429);
    expect(third.json().error).toMatchObject({ code: "RATE_LIMITED" });
    expect(third.json().request_id).toEqual(expect.any(String));
    expect(third.headers["retry-after"]).toEqual(expect.any(String));
    await app.close();
  });

  it("rejects an unsigned or forged webhook", async () => {
    const app = await build();
    const event = { eventId: "evt-3", paymentId: "x", confirmations: 99, network: "TRX" };
    const unsigned = await app.inject({ method: "POST", url: "/v1/payments/webhook/crypto", payload: event });
    expect(unsigned.statusCode).toBe(401);
    const forged = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": "a".repeat(64) },
      payload: event,
    });
    expect(forged.statusCode).toBe(401);
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("leaves a deposit confirmed but uncredited when no wallet is configured", async () => {
    const app = await build(false);
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" } });
    const paymentId = dep.json().data.paymentId;
    const event = { eventId: "evt-4", paymentId, amount: "0.5", confirmations: 3, network: "BTC" };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect(res.json().data).toMatchObject({ processed: true, credited: false, reason: "wallet_not_configured" });
    // the payment is still recorded as confirmed so reconciliation can finish it
    expect((await repo.findById(paymentId))?.status).toBe("confirmed");
    await app.close();
  });

  /**
   * A withdrawal has to take the money.
   *
   * It did not, anywhere. The wallet client the service was given had `credit` and nothing
   * else, so the service *could not* debit: a below-threshold withdrawal is approved on
   * request and a larger one on review, and neither path charged the player. The balance
   * they see never fell, however many withdrawals had been paid out.
   *
   * The existing suite passed throughout because its one withdrawal case asserted the
   * request stage does not debit -- which is correct -- and nothing ever asserted that the
   * approval does.
   */
  it("charges a withdrawal that is approved on request", async () => {
    const app = await build();
    // below the review threshold, so it is approved immediately with no human involved
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50.00000000", destination: { address: "0xabc" } },
    });
    expect(res.statusCode).toBe(201);
    // approval and payout happen in the same request; nothing is left "approved but unpaid"
    expect(res.json().data.status).toBe("completed");
    expect(debits).toHaveLength(1);
    expect(debits[0]?.amount).toBe("50.00000000");
    expect(debits[0]?.userId).toBe(user["x-user-id"]);
    expect(payouts).toHaveLength(1);
    expect(payouts[0]?.amount).toBe("50.00000000");
    await app.close();
  });

  it("refuses a withdrawal the balance cannot cover and records a failed row", async () => {
    const app = await build();
    debits.fail = true;
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50.00000000", destination: { address: "0xabc" } },
    });
    expect(res.statusCode).toBe(422);
    // The row is persisted first, but a failed debit moved no money, so it can
    // be terminalised immediately with no reversal work.
    const rows = repo.payments.filter((x) => x.direction === "withdrawal");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(payouts).toHaveLength(0);
    expect(repo.reversals).toHaveLength(0);
    await app.close();
  });

  it("charges a held withdrawal when it is approved", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" } },
    });
    expect(req.json().data.status).toBe("awaiting_approval");
    // held means held: nothing is taken until a decision is made
    expect(debits).toHaveLength(0);

    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    // first approval
    const first = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "22222222-2222-4222-8222-222222222222" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.status).toBe("awaiting_second_approval");
    expect(debits).toHaveLength(0);
    // second approval by a different admin
    const second = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "33333333-3333-4333-8333-333333333333" },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.status).toBe("completed");
    expect(debits).toHaveLength(1);
    expect(debits[0]?.amount).toBe("5000.00000000");
    expect(payouts).toHaveLength(1);
    expect(payouts[0]?.paymentId).toBe(id);
    await app.close();
  });

  it("refuses to decide a withdrawal that is not awaiting review", async () => {
    /**
     * The route never looked at the current state, so an already-approved withdrawal could be
     * approved again -- and an already *rejected* one flipped to approved. A retried request
     * or a second click quietly re-decided a settled withdrawal.
     */
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" } },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };

    expect((await app.inject({
      method: "POST", url: `/internal/payments/${id}/reject`, headers,
      payload: { adminId: "22222222-2222-4222-8222-222222222222" },
    })).statusCode).toBe(200);
    // now rejected: approving it must not quietly re-decide it
    expect((await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers, payload: { adminId: "admin-2" },
    })).statusCode).toBe(409);
    // and nothing was taken
    expect(debits).toHaveLength(0);
    await app.close();
  });

  it("does not let a stale reject overwrite an interleaved approval", async () => {
    /**
     * Regression: the reject route used to read the row, then call two separate
     * unconditional UPDATEs. An approval that landed between the read and the
     * writes left the row `rejected` while still carrying a first-approver
     * claim. The state guard must be part of the update itself.
     */
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" } },
    });
    const id = created.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    const originalFindById = repo.findById.bind(repo);
    const stale = (await originalFindById(id))!;
    let interleaveNextRead = false;
    repo.findById = async (requestedId: string) => {
      if (interleaveNextRead) {
        interleaveNextRead = false;
        const approve = await app.inject({
          method: "POST", url: `/internal/payments/${id}/approve`, headers,
          payload: { adminId: "admin-1" },
        });
        expect(approve.statusCode).toBe(200);
        // Hand the stale first-approval snapshot to the in-flight reject.
        return stale;
      }
      return originalFindById(requestedId);
    };

    interleaveNextRead = true;
    const reject = await app.inject({
      method: "POST", url: `/internal/payments/${id}/reject`, headers,
      payload: { adminId: "admin-2" },
    });
    expect(reject.statusCode).toBe(409);
    expect(reject.json().error.code).toBe("IDEMPOTENCY_CONFLICT");

    const row = await originalFindById(id);
    expect(row?.status).toBe("awaiting_second_approval");
    expect(row?.firstApproverId).toBe("admin-1");
    expect(row?.reviewedBy).toBe("admin-1");
    expect(debits).toHaveLength(0);
    await app.close();
  });

  it("leaves a held withdrawal undecided when the balance cannot cover it", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" } },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "admin-1" },
    });
    debits.fail = true;
    const res = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "admin-2" },
    });
    expect(res.statusCode).toBe(422);
    const row = (await repo.findById(id))!;
    expect(row.status).toBe("awaiting_second_approval");
    await app.close();
  });

  it("holds a large withdrawal for approval without debiting anything", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "2500", currency: "USDT", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({ status: "awaiting_approval", requiresApproval: true });
    // the wallet debit happens on approval, so nothing moved yet
    expect(credits).toHaveLength(0);
    await app.close();
  });

  it("auto-approves a small withdrawal", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.json().data).toMatchObject({ status: "completed", requiresApproval: false });
    await app.close();
  });

  it("404s another user's payment rather than confirming it exists", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    const id = created.json().data.paymentId;
    const res = await app.inject({ method: "GET", url: `/v1/payments/${id}`, headers: { "x-user-id": "someone-else" } });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("404s a non-uuid payment id instead of letting Postgres throw a 500", async () => {
    const app = await build();
    // Mirror the real repository: any string reaches the uuid column and throws.
    repo.findById = async () => {
      throw new Error('invalid input syntax for type uuid: "methods"');
    };
    const res = await app.inject({ method: "GET", url: "/v1/payments/methods", headers: user });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
    await app.close();
  });

  it("never returns the withdrawal destination in a payment payload", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "fiat", amount: "50", destination: { accountNumber: "1234567890", ifsc: "X0" } },
    });
    const id = created.json().data.paymentId;
    const res = await app.inject({ method: "GET", url: `/v1/payments/${id}`, headers: user });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("1234567890");
    await app.close();
  });

  it("401s player routes without a user context", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/v1/payments" })).statusCode).toBe(401);
    await app.close();
  });

  it("lets the admin service list and review pending withdrawals", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" } },
    });
    const id = created.json().data.paymentId;

    expect((await app.inject({ method: "GET", url: "/internal/payments?status=awaiting_approval" })).statusCode).toBe(401);
    const list = await app.inject({ method: "GET", url: "/internal/payments?status=awaiting_approval", headers: service });
    expect(list.json().data.items).toHaveLength(1);

    const first = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers: service,
      payload: { adminId: "admin-1" },
    });
    expect(first.json().data.status).toBe("awaiting_second_approval");
    const second = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers: service,
      payload: { adminId: "admin-2" },
    });
    expect(second.json().data.status).toBe("completed");
    expect((await repo.findById(id))?.reviewedBy).toBe("admin-1");
    await app.close();
  });

  it("refuses to review a deposit as if it were a withdrawal", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" } });
    const res = await app.inject({
      method: "POST", url: `/internal/payments/${dep.json().data.paymentId}/approve`, headers: service,
      payload: { adminId: "admin-1" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("holds an otherwise auto-approved withdrawal because of real velocity and turnover", async () => {
    const app = await build();
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    // 3 withdrawals in 24h totalling 900 against a 1000 deposit: velocity 30 + turnover 18
    for (const amount of ["300", "300", "300"]) {
      seedPayment({ direction: "withdrawal", amount, status: "approved", createdAt: recent });
    }
    // Outside the window, and a rejected request, must not inflate the score
    seedPayment({ direction: "withdrawal", amount: "5000", status: "approved", createdAt: threeDaysAgo });
    seedPayment({ direction: "withdrawal", amount: "5000", status: "rejected", createdAt: recent });
    seedPayment({ direction: "deposit", amount: "1000", status: "confirmed", createdAt: threeDaysAgo });

    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      // far below the 1000 review threshold: only the real risk signals can hold it
      payload: { method: "crypto", amount: "100", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({ status: "awaiting_approval", requiresApproval: true });
    expect(debits).toHaveLength(0); // held withdrawals are charged only on review
    await app.close();
  });

  it("freezes a withdrawal when velocity, turnover and balance ratio all breach", async () => {
    const app = await build();
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    // 1000 withdrawn in 24h against 800 deposited: velocity 30 + turnover 25
    for (let i = 0; i < 5; i++) {
      seedPayment({ direction: "withdrawal", amount: "200", status: "approved", createdAt: recent });
    }
    seedPayment({ direction: "deposit", amount: "800", status: "confirmed", createdAt: recent });
    walletBalance = "10000.00000000";

    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      // 100% of balance adds the final 20 points -> score 75, band freeze
      payload: { method: "crypto", amount: "10000", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.status).toBe("rejected");
    expect(debits).toHaveLength(0); // a frozen account is never charged
    await app.close();
  });

  it("replays a withdrawal by Idempotency-Key header and ignores the legacy body key", async () => {
    const app = await build();
    const key = randomUUID();
    const headers = { ...user, "Idempotency-Key": key };
    const first = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "body-1" },
    });
    const replay = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "body-2" },
    });
    expect(first.statusCode).toBe(201);
    expect(replay.json().data.paymentId).toBe(first.json().data.paymentId);
    expect(repo.payments.filter((p) => p.direction === "withdrawal")).toHaveLength(1);
    expect(debits).toHaveLength(1); // a replay must not charge the wallet twice
    expect(payouts).toHaveLength(1); // and must not pay the provider twice either
    expect(repo.payments[0]!.idempotencyKey).toBe(key);
    expect(debits[0]!.idempotencyKey).toBe(`withdrawal:${first.json().data.paymentId}`);
    expect(payouts[0]!.idempotencyKey).toBe(`payout:${first.json().data.paymentId}`);

    // with no header, the body key still works (backwards compatibility)
    const legacy = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "body-1" },
    });
    expect(legacy.json().data.paymentId).not.toBe(first.json().data.paymentId);
    expect(repo.payments.filter((p) => p.direction === "withdrawal")).toHaveLength(2);
    await app.close();
  });

  it("replays a fiat deposit by Idempotency-Key header", async () => {
    const app = await build();
    const key = randomUUID();
    const headers = { ...user, "Idempotency-Key": key };
    const payload = { amount: "100", currency: "INR", provider: "upi", idempotencyKey: "legacy-deposit" };
    const first = await app.inject({ method: "POST", url: "/v1/payments/deposit/fiat", headers, payload });
    const replay = await app.inject({ method: "POST", url: "/v1/payments/deposit/fiat", headers, payload });
    expect(first.statusCode).toBe(201);
    expect(replay.json().data.paymentId).toBe(first.json().data.paymentId);
    expect(repo.payments.filter((p) => p.direction === "deposit")).toHaveLength(1);
    expect(repo.payments[0]!.idempotencyKey).toBe(key);
    await app.close();
  });

  it("rejects a malformed Idempotency-Key header with 400 VALIDATION_ERROR", async () => {
    const app = await build();
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw",
      headers: { ...user, "Idempotency-Key": "not-a-uuid" },
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    // an empty header is invalid too; it must not fall back to the body field
    const empty = await app.inject({
      method: "POST", url: "/v1/payments/withdraw",
      headers: { ...user, "Idempotency-Key": "" },
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "body-1" },
    });
    expect(empty.statusCode).toBe(400);
    expect(repo.payments).toHaveLength(0);
    expect(debits).toHaveLength(0);
    await app.close();
  });

  it("refuses a withdrawal with 503 when a risk lookup fails", async () => {
    const app = await build();
    repo.getWithdrawalRiskStats = async () => {
      throw new Error("payments database unavailable");
    };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    // fail closed: no debit, no payment row an operator could pay out against
    expect(debits).toHaveLength(0);
    expect(repo.payments).toHaveLength(0);
    await app.close();
  });

  it("refuses a withdrawal with 503 when the wallet balance cannot be read", async () => {
    const app = await build();
    balanceLookupFails = true;
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(debits).toHaveLength(0);
    expect(repo.payments).toHaveLength(0);
    await app.close();
  });

  it("refuses a withdrawal with 503 when no wallet is configured", async () => {
    const app = await build(false);
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
  });

  it("credits the provider-confirmed fiat amount, not the client's checkout amount", async () => {
    const app = await build();
    const dep = await app.inject({
      method: "POST", url: "/v1/payments/deposit/fiat", headers: user,
      payload: { amount: "100", currency: "INR", provider: "upi" },
    });
    const paymentId = dep.json().data.paymentId;
    const event = {
      eventId: "evt-fiat-amount", paymentId, status: "confirmed",
      amount: "250", currency: "INR", providerRef: "fiat-ref-1",
    };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/fiat",
      headers: { "x-signature": sign(event, FIAT_SECRET) },
      payload: event,
    });
    expect(res.json().data).toMatchObject({ processed: true, credited: true, status: "confirmed" });
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amount).toBe("250.00000000");
    expect((await repo.findById(paymentId))?.amount).toBe("250.00000000");
    await app.close();
  });

  it("ignores a deposit callback that names a withdrawal", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" } },
    });
    const paymentId = req.json().data.paymentId;
    const event = {
      eventId: "evt-wrong-direction", paymentId, amount: "100",
      confirmations: 20, network: "TRX", txHash: "0xwrong",
    };
    const res = await app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect(res.json().data).toMatchObject({ processed: false, credited: false, reason: "wrong_payment" });
    expect(credits).toHaveLength(0);
    expect((await repo.findById(paymentId))?.status).toBe("awaiting_approval");
    await app.close();
  });

  it("deduplicates a redelivery with a fresh event id but the same tx hash or provider ref", async () => {
    const app = await build();
    const firstDep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const secondDep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const firstId = firstDep.json().data.paymentId;
    const secondId = secondDep.json().data.paymentId;

    const first = { eventId: "evt-hash-1", paymentId: firstId, amount: "10", confirmations: 20, network: "TRX", txHash: "0xshared" };
    const replay = { ...first, eventId: "evt-hash-2", paymentId: secondId };
    const sendCrypto = (event: Record<string, unknown>) => app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    expect((await sendCrypto(first)).json().data.credited).toBe(true);
    expect((await sendCrypto(replay)).json().data).toMatchObject({ reason: "duplicate_transaction" });
    expect(credits).toHaveLength(1);

    const withRef = { eventId: "evt-ref-1", paymentId: secondId, amount: "10", confirmations: 20, network: "TRX", providerRef: "provider-ref-1" };
    const refReplay = { ...withRef, eventId: "evt-ref-2", paymentId: firstId };
    expect((await sendCrypto(withRef)).json().data.credited).toBe(true);
    expect((await sendCrypto(refReplay)).json().data).toMatchObject({ reason: "duplicate_provider_ref" });
    expect(credits).toHaveLength(2);
    await app.close();
  });

  it("does not let a late low-confirmation event regress a confirmed deposit", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "USDT", network: "TRC20" } });
    const paymentId = dep.json().data.paymentId;
    const sendCrypto = (event: Record<string, unknown>) => app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });
    const confirmed = { eventId: "evt-depth-1", paymentId, amount: "15", confirmations: 20, network: "TRX" };
    expect((await sendCrypto(confirmed)).json().data.credited).toBe(true);

    const stale = { eventId: "evt-depth-2", paymentId, amount: "15", confirmations: 3, network: "TRX" };
    expect((await sendCrypto(stale)).json().data).toMatchObject({ reason: "stale_event" });
    expect(credits).toHaveLength(1);
    const row = (await repo.findById(paymentId))!;
    expect(row.status).toBe("confirmed");
    expect(row.confirmations).toBe(20);
    await app.close();
  });

  it("retries a webhook whose wallet credit failed instead of consuming it", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" } });
    const paymentId = dep.json().data.paymentId;
    const event = { eventId: "evt-retry", paymentId, amount: "0.5", confirmations: 3, network: "BTC" };
    const sendCrypto = () => app.inject({
      method: "POST", url: "/v1/payments/webhook/crypto",
      headers: { "x-signature": sign(event, CRYPTO_SECRET) },
      payload: event,
    });

    credits.fail = true;
    expect((await sendCrypto()).json().data.credited).toBe(false);
    expect(repo.processedWebhooks.has(event.eventId)).toBe(false);

    credits.length = 0;
    credits.fail = false;
    expect((await sendCrypto()).json().data.credited).toBe(true);
    expect(repo.processedWebhooks.has(event.eventId)).toBe(true);
    expect(credits).toHaveLength(1);
    await app.close();
  });

  it("validates currency before it can split risk or settlement buckets", async () => {
    const app = await build();
    const badFiat = await app.inject({
      method: "POST", url: "/v1/payments/deposit/fiat", headers: user,
      payload: { amount: "100", currency: "XYZ", provider: "upi" },
    });
    const badWithdrawal = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "fiat", amount: "50", currency: "BTC", destination: { accountNumber: "1" } },
    });
    expect(badFiat.statusCode).toBe(400);
    expect(badWithdrawal.statusCode).toBe(400);
    expect(repo.payments).toHaveLength(0);
    await app.close();
  });

  it("requires two distinct admins and attributes the first approval", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" } },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    const review = (adminId?: string) => app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: adminId ? { adminId } : {},
    });

    expect((await review()).statusCode).toBe(400);
    expect((await review("22222222-2222-4222-8222-222222222222")).statusCode).toBe(200);
    expect((await review("22222222-2222-4222-8222-222222222222")).statusCode).toBe(409);
    expect((await repo.findById(id))?.firstApproverId).toBe("22222222-2222-4222-8222-222222222222");
    expect(payouts).toHaveLength(0);
    await app.close();
  });

  it("lists both live review states in the admin's pending queue", async () => {
    const app = await build();
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    const create = () => app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" } },
    });
    const first = (await create()).json().data.paymentId;
    await create();
    await app.inject({
      method: "POST", url: `/internal/payments/${first}/approve`, headers,
      payload: { adminId: "admin-1" },
    });

    const pending = await app.inject({ method: "GET", url: "/internal/payments?status=pending", headers });
    expect(pending.json().data.items).toHaveLength(2);
    const awaitingSecond = await app.inject({ method: "GET", url: "/internal/payments?status=awaiting_second_approval", headers });
    expect(awaitingSecond.json().data.items).toHaveLength(1);
    expect(awaitingSecond.json().data.items[0].id).toBe(first);
    await app.close();
  });

  it("reverses the debit and records a failed payout rather than an unpaid approval", async () => {
    const app = await build();
    payouts.fail = true;
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    // a failed response is an error envelope, so get the id from the recorded row
    const id = repo.payments.find((p) => p.direction === "withdrawal")!.id;
    expect(res.statusCode).toBe(502);
    expect((await repo.findById(id))?.status).toBe("failed");
    expect(debits).toHaveLength(1);
    expect(payouts).toHaveLength(1);
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({
      userId: user["x-user-id"],
      amount: "50.00000000",
      idempotencyKey: `withdrawal-reversal:${id}`,
    });
    await app.close();
  });

  it("resumes an approved withdrawal whose payout never started", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" } },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "admin-1" },
    });
    // Simulate a crash after the second claim: the row is `approved`, the money
    // was debited, but no provider call was made yet.
    const row = repo.payments.find((p) => p.id === id)!;
    row.status = "approved";
    row.secondApproverId = "admin-2";
    debits.push({ userId: user["x-user-id"]!, amount: row.amount, idempotencyKey: `withdrawal:${id}` });

    const resumed = await app.inject({
      method: "POST", url: `/internal/payments/${id}/approve`, headers,
      payload: { adminId: "admin-3" },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().data.status).toBe("completed");
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ paymentId: id, idempotencyKey: `payout:${id}` });
    expect(debits[0]?.idempotencyKey).toBe(`withdrawal:${id}`);
    await app.close();
  });

  it("does not debit before the withdrawal row is persisted", async () => {
    const app = await build();
    repo.createError = new Error("payments database unavailable");
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(repo.payments).toHaveLength(0);
    expect(debits).toHaveLength(0);
    expect(credits).toHaveLength(0);
    expect(repo.reversals).toHaveLength(0);
    await app.close();
  });

  it("keeps a withdrawal retryable when the reversal credit returns false", async () => {
    const app = await build();
    const idempotencyKey = randomUUID();
    credits.fail = true;
    payouts.fail = true;
    const failed = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: { ...user, "idempotency-key": idempotencyKey },
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(failed.statusCode).toBe(502);
    const row = repo.payments.find((p) => p.direction === "withdrawal")!;
    // A false reversal is not confirmation: no money has been guaranteed back.
    expect(row.status).toBe("pending");
    expect(repo.reversals).toHaveLength(1);
    expect(repo.reversals[0]).toMatchObject({ status: "pending", paymentId: row.id });
    expect(repo.reversals[0]!.idempotencyKey).toBe(withdrawalReversalKey(row.id));

    credits.fail = false;
    const drained = await processReversalOutbox(repo, {
      credit: async (input) => {
        credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
        return !credits.fail;
      },
    });
    expect(drained).toEqual({ claimed: 1, completed: 1, pending: 0 });
    expect((await repo.findById(row.id))?.status).toBe("failed");
    expect(repo.reversals[0]!.status).toBe("done");
    // One failed attempt and one confirmed retry, both under the persisted key.
    expect(credits.filter((c) => c.idempotencyKey === withdrawalReversalKey(row.id))).toHaveLength(2);
    await app.close();
  });

  it("replays a failed provider withdrawal without a second debit or payout", async () => {
    const app = await build();
    const idempotencyKey = randomUUID();
    credits.fail = true;
    payouts.fail = true;
    const first = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: { ...user, "idempotency-key": idempotencyKey },
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(first.statusCode).toBe(502);
    const row = repo.payments.find((p) => p.direction === "withdrawal")!;
    const replay = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: { ...user, "idempotency-key": idempotencyKey },
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().data.paymentId).toBe(row.id);
    expect(debits).toHaveLength(1);
    expect(payouts).toHaveLength(1);
    expect(debits[0]?.idempotencyKey).toBe(`withdrawal:${row.id}`);
    await app.close();
  });

  it("gives a concurrent same-key withdrawal loser no unpersisted debit", async () => {
    const app = await build();
    const idempotencyKey = randomUUID();
    const [a, b] = await Promise.all([
      app.inject({
        method: "POST", url: "/v1/payments/withdraw", headers: { ...user, "idempotency-key": idempotencyKey },
        payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
      }),
      app.inject({
        method: "POST", url: "/v1/payments/withdraw", headers: { ...user, "idempotency-key": idempotencyKey },
        payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" } },
      }),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().data.paymentId).toBe(b.json().data.paymentId);
    const rows = repo.payments.filter((p) => p.direction === "withdrawal");
    expect(rows).toHaveLength(1);
    expect(debits).toHaveLength(1);
    expect(debits[0]?.idempotencyKey).toBe(`withdrawal:${rows[0]!.id}`);
    await app.close();
  });
});

describe("atomic payment idempotency", () => {
  const committed: PaymentRow = {
    id: "11111111-1111-4111-8111-111111111111",
    userId: "u1",
    direction: "deposit",
    method: "fiat",
    currency: "USD",
    amount: "10.00000000",
    status: "pending",
    provider: "upi",
    providerRef: null,
    cryptoAddress: null,
    txHash: null,
    confirmations: 0,
    destination: null,
    reviewedBy: null,
    firstApproverId: null,
    secondApproverId: null,
    idempotencyKey: "same-key",
    idempotencyFingerprint: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("returns the winning row when two replays race on the same key", async () => {
    const statements: string[] = [];
    const pool = {
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.startsWith("INSERT")) return { rows: [] }; // unique index won
        if (sql.includes("WHERE idempotency_key")) return { rows: [committed] };
        return { rows: [] };
      },
    };
    const repo = new PgPaymentRepository(pool as never);
    const row = await repo.create({
      userId: "u1",
      direction: "deposit",
      method: "fiat",
      currency: "USD",
      amount: "10",
      status: "pending",
      provider: "upi",
      idempotencyKey: "same-key",
    });
    expect(row).toEqual(committed);
    expect(statements[0]).toContain("ON CONFLICT (idempotency_key) DO NOTHING");
    expect(statements.some((s) => s.includes("WHERE idempotency_key"))).toBe(true);
  });
});
