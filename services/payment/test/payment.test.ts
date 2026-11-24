import { describe, it, expect, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import TypeRedis from "ioredis";
import RedisMock from "ioredis-mock";
import { paymentEnvSchema, confirmationRequirements, type PaymentEnv } from "../src/env.js";
import { buildPaymentService } from "../src/app.js";
import { FakePaymentRepository } from "./fake-repo.js";
import {
  isValidDepositAddress,
  isFullyConfirmed,
  isPositiveAmount,
  normaliseAmount,
  resolveNetwork,
  verifyWebhookSignature,
  withdrawalStatus,
} from "../src/payment.js";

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

  it("accepts only real, network-shaped deposit addresses", () => {
    expect(isValidDepositAddress("BTC", "BTC", "bc1q" + "q".repeat(38))).toBe(true);
    expect(isValidDepositAddress("USDT", "TRC20", "T" + "a".repeat(33))).toBe(true);
    expect(isValidDepositAddress("ETH", "ERC20", "0x" + "a".repeat(40))).toBe(true);
    expect(isValidDepositAddress("SOL", "SOL", "a".repeat(44))).toBe(true);
    // the old SHA256/service-token placeholders must never pass
    expect(isValidDepositAddress("BTC", "BTC", "bc1q" + "1".repeat(38))).toBe(false); // hex placeholder, '1' is not bech32
    expect(isValidDepositAddress("BTC", "BTC", "bc1q" + "b".repeat(38))).toBe(false); // 'b' is not bech32 data
    expect(isValidDepositAddress("USDT", "TRC20", "0x" + "a".repeat(40))).toBe(false);
    expect(isValidDepositAddress("ETH", "ERC20", "T" + "a".repeat(33))).toBe(false);
    expect(isValidDepositAddress("XYZ", "XYZ", "anything")).toBe(false);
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
  let credits: Array<{ userId: string; amount: string; idempotencyKey: string }>;
  let debits: Array<{ userId: string; amount: string; idempotencyKey: string }> & { fail?: boolean };
  let published: Array<{ type: string; payload: Record<string, unknown> }>;
  const user = { "x-user-id": "user-1" };
  const service = { "x-service-token": env.SERVICE_TOKEN };

  beforeEach(() => {
    repo = new FakePaymentRepository();
    credits = [];
    debits = [];
    debits.fail = false;
    published = [];
  });

  // Deterministic *format-valid* addresses from a test custody seam. Production
  // supplies a real HD/KMS deriver; the service never derives from a seed here.
  const bech32Suffix = "023456789";
  const base58Suffix = "123456789";
  const addressFor = (network: string, index: number): string => {
    const net = network.toUpperCase();
    if (net === "BTC") return `bc1q${"q".repeat(37)}${bech32Suffix[index % 9]}`;
    if (net === "TRC20") return `T${"a".repeat(32)}${base58Suffix[index % 9]}`;
    if (net === "SOL") return `${"a".repeat(43)}${base58Suffix[index % 9]}`;
    return `0x${"a".repeat(39)}${(index % 16).toString(16)}`;
  };
  const benignRisk = async () => ({
    balance: "10000",
    depositedLast30d: "10000",
    deviceAccountCount: 1,
    accountDeviceCount: 1,
    winStreak: 0,
    isNewAccount: false,
  });

  const build = (wallet: boolean = true, opts: { risk?: boolean; deriver?: boolean } = {}) =>
    buildPaymentService({
      env,
      repo,
      // keep the suite off the network: the rate limiter must not need a real Redis
      redis: new RedisMock() as unknown as TypeRedis,
      publish: async (type, payload) => {
        published.push({ type, payload });
        return { streamKey: "", id: "" };
      },
      wallet: wallet
        ? {
            credit: async (input) => {
                credits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
                return true;
              },
            // withdrawals have to be able to take the money: without this the service had no
            // way to charge one, so an approved withdrawal left the balance untouched
            debit: async (input) => {
                debits.push({ userId: input.userId, amount: input.amount, idempotencyKey: input.idempotencyKey });
                return debits.fail ? { ok: false, code: "INSUFFICIENT_FUNDS" } : { ok: true };
              },
          }
        : null,
      addressDeriver: opts.deriver === false
        ? null
        : { derive: ({ network, index }) => addressFor(network, index) },
      riskSignals: opts.risk === false ? undefined : benignRisk,
    });

  const sign = (body: unknown, secret: string) =>
    createHmac("sha256", secret).update(JSON.stringify(body)).digest("hex");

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

  it("replays a retried deposit instead of minting a second payment", async () => {
    const app = await build();
    const payload = { coin: "USDT", network: "TRC20", idempotencyKey: "dep-1" };
    const a = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    const b = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload });
    expect(a.json().data.paymentId).toBe(b.json().data.paymentId);
    expect(repo.payments).toHaveLength(1);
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
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "payment.confirmed",
      payload: {
        paymentId,
        userId: "user-1",
        direction: "deposit",
        currency: "USDT",
        amount: "25.00000000",
      },
    });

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

  it("publishes payment.confirmed only on a fiat deposit's confirmed transition", async () => {
    const app = await build();
    const row = await repo.create({
      userId: "user-1",
      direction: "deposit",
      method: "fiat",
      currency: "USD",
      amount: "100.00",
      status: "pending",
      provider: "fiat",
    });
    const pendingEvent = { eventId: "fiat-pending-1", paymentId: row.id, status: "pending" };
    const pending = await app.inject({
      method: "POST", url: "/v1/payments/webhook/fiat",
      headers: { "x-signature": sign(pendingEvent, FIAT_SECRET) },
      payload: pendingEvent,
    });
    expect(pending.statusCode).toBe(200);
    expect(published).toHaveLength(0);
    expect(credits).toHaveLength(0);

    const confirmedEvent = { eventId: "fiat-confirmed-1", paymentId: row.id, status: "confirmed", providerRef: "ref-1" };
    const confirmed = await app.inject({
      method: "POST", url: "/v1/payments/webhook/fiat",
      headers: { "x-signature": sign(confirmedEvent, FIAT_SECRET) },
      payload: confirmedEvent,
    });
    expect(confirmed.statusCode).toBe(200);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "payment.confirmed",
      payload: {
        paymentId: row.id,
        userId: "user-1",
        direction: "deposit",
        amount: "100.00",
        currency: "USD",
      },
    });

    const repeatEvent = { eventId: "fiat-confirmed-2", paymentId: row.id, status: "confirmed" };
    await app.inject({
      method: "POST", url: "/v1/payments/webhook/fiat",
      headers: { "x-signature": sign(repeatEvent, FIAT_SECRET) },
      payload: repeatEvent,
    });
    expect(published).toHaveLength(1);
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
      payload: { method: "crypto", amount: "50.00000000", destination: { address: "0xabc" }, idempotencyKey: "w-50-a" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.status).toBe("approved");
    expect(debits).toHaveLength(1);
    expect(debits[0]?.amount).toBe("50.00000000");
    expect(debits[0]?.userId).toBe(user["x-user-id"]);
    await app.close();
  });

  it("refuses a withdrawal the balance cannot cover, and records nothing", async () => {
    const app = await build();
    debits.fail = true;
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50.00000000", destination: { address: "0xabc" }, idempotencyKey: "w-50-a" },
    });
    expect(res.statusCode).toBe(422);
    // no withdrawal row the operator could pay out against money that was never taken
    expect(repo.payments.filter((x) => x.direction === "withdrawal")).toHaveLength(0);
    await app.close();
  });

  it("charges a held withdrawal when it is approved", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" }, idempotencyKey: "w-5000-a" },
    });
    expect(req.json().data.status).toBe("awaiting_approval");
    // held means held: nothing is taken until a decision is made
    expect(debits).toHaveLength(0);

    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    // first approval
    const first = await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers,
      payload: { decision: "approved", adminId: "22222222-2222-4222-8222-222222222222" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.status).toBe("awaiting_second_approval");
    expect(debits).toHaveLength(0);
    // second approval by a different admin
    const second = await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers,
      payload: { decision: "approved", adminId: "33333333-3333-4333-8333-333333333333" },
    });
    expect(second.statusCode).toBe(200);
    expect(debits).toHaveLength(1);
    expect(debits[0]?.amount).toBe("5000.00000000");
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
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" }, idempotencyKey: "w-5000-a" },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };

    expect((await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers, payload: { decision: "rejected", adminId: "11111111-1111-4111-8111-111111111111" },
    })).statusCode).toBe(200);
    // now rejected: approving it must not quietly re-decide it
    expect((await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers, payload: { decision: "approved", adminId: "11111111-1111-4111-8111-111111111111" },
    })).statusCode).toBe(409);
    // and nothing was taken
    expect(debits).toHaveLength(0);
    await app.close();
  });

  it("leaves a held withdrawal undecided when the balance cannot cover it", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000.00000000", destination: { address: "0xabc" }, idempotencyKey: "w-5000-a" },
    });
    const id = req.json().data.paymentId;
    const headers = { "x-service-token": env.SERVICE_TOKEN };
    await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers,
      payload: { decision: "approved", adminId: "11111111-1111-4111-8111-111111111111" },
    });
    debits.fail = true;
    const res = await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers,
      payload: { decision: "approved", adminId: "22222222-2222-4222-8222-222222222222" },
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
      payload: { method: "crypto", amount: "2500", currency: "USDT", destination: { address: "TXYZ" }, idempotencyKey: "w-2500" },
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
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "w-50" },
    });
    expect(res.json().data).toMatchObject({ status: "approved", requiresApproval: false });
    await app.close();
  });

  it("404s another user's payment rather than confirming it exists", async () => {
    const app = await build();
    const created = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "w-50" },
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
      payload: { method: "fiat", amount: "50", destination: { accountNumber: "1234567890", ifsc: "X0" }, idempotencyKey: "w-fiat-50" },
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
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" }, idempotencyKey: "w-5000" },
    });
    const id = created.json().data.paymentId;

    expect((await app.inject({ method: "GET", url: "/internal/payments?status=awaiting_approval" })).statusCode).toBe(401);
    const list = await app.inject({ method: "GET", url: "/internal/payments?status=awaiting_approval", headers: service });
    expect(list.json().data.items).toHaveLength(1);

    const first = await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers: service,
      payload: { decision: "approved", adminId: "11111111-1111-4111-8111-111111111111" },
    });
    expect(first.json().data.status).toBe("awaiting_second_approval");
    const second = await app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers: service,
      payload: { decision: "approved", adminId: "22222222-2222-4222-8222-222222222222" },
    });
    expect(second.json().data.status).toBe("approved");
    expect((await repo.findById(id))?.reviewedBy).toBe("22222222-2222-4222-8222-222222222222");
    await app.close();
  });

  it("refuses to review a deposit as if it were a withdrawal", async () => {
    const app = await build();
    const dep = await app.inject({ method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" } });
    const res = await app.inject({
      method: "POST", url: `/internal/payments/${dep.json().data.paymentId}/review`, headers: service,
      payload: { decision: "approved", adminId: "11111111-1111-4111-8111-111111111111" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("requires an idempotency key on withdrawal and replays without a second debit", async () => {
    const app = await build();
    const base = { method: "crypto", amount: "50", destination: { address: "TXYZ" } };
    const missing = await app.inject({ method: "POST", url: "/v1/payments/withdraw", headers: user, payload: base });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toContain("idempotencyKey");

    const payload = { ...base, idempotencyKey: "withdraw-replay-1" };
    const first = await app.inject({ method: "POST", url: "/v1/payments/withdraw", headers: user, payload });
    const second = await app.inject({ method: "POST", url: "/v1/payments/withdraw", headers: user, payload });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.paymentId).toBe(first.json().data.paymentId);
    expect(repo.payments).toHaveLength(1);
    expect(debits).toHaveLength(1);
    // the wallet key is derived from the persisted payment id, not a random request value
    expect(debits[0]!.idempotencyKey).toBe(`withdrawal:${first.json().data.paymentId}`);
    await app.close();
  });

  it("does not record a withdrawal when the wallet debit fails", async () => {
    const app = await build();
    debits.fail = true;
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "w-fail" },
    });
    expect(res.statusCode).toBe(422);
    expect(debits).toHaveLength(1);
    expect(repo.payments.filter((p) => p.direction === "withdrawal")).toHaveLength(0);
    await app.close();
  });

  it("fails closed to review hold when real risk signals are unavailable or incomplete", async () => {
    const noSignals = await build(true, { risk: false });
    const held = await noSignals.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "w-no-signals" },
    });
    expect(held.json().data).toMatchObject({ status: "awaiting_approval", requiresApproval: true });
    expect(debits).toHaveLength(0);
    await noSignals.close();

    const incomplete = await buildPaymentService({
      env, repo, redis: new RedisMock() as unknown as TypeRedis,
      addressDeriver: { derive: ({ network, index }) => addressFor(network, index) },
      riskSignals: async () => ({ balance: "10000" } as any),
    });
    const held2 = await incomplete.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "50", destination: { address: "TXYZ" }, idempotencyKey: "w-incomplete" },
    });
    expect(held2.json().data.status).toBe("awaiting_approval");
    await incomplete.close();
  });

  it("rejects a withdrawal when real risk signals put it in the freeze band", async () => {
    // Many accounts on one device + many devices on this account is real fraud
    // signal data supplied by the risk client, not a hardcoded assumption.
    const app = await buildPaymentService({
      env, repo, redis: new RedisMock() as unknown as TypeRedis,
      addressDeriver: { derive: ({ network, index }) => addressFor(network, index) },
      riskSignals: async () => ({
        balance: "150", depositedLast30d: "1000",
        deviceAccountCount: 10, accountDeviceCount: 10, winStreak: 20, isNewAccount: true,
      }),
    });
    const res = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "150", destination: { address: "TXYZ" }, idempotencyKey: "w-freeze" },
    });
    expect(res.json().data.status).toBe("rejected");
    await app.close();
  });

  it("never issues a fabricated deposit address without a custody deriver", async () => {
    const noDeriver = await build(true, { deriver: false });
    const res = await noDeriver.inject({
      method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain("bc1q");
    expect(repo.addresses).toHaveLength(0);
    await noDeriver.close();

    const badDeriver = await buildPaymentService({
      env, repo, redis: new RedisMock() as unknown as TypeRedis,
      addressDeriver: { derive: () => "bc1q" + "not-a-real-address" },
    });
    const bad = await badDeriver.inject({
      method: "POST", url: "/v1/payments/deposit/crypto", headers: user, payload: { coin: "BTC", network: "BTC" },
    });
    // an invalid derivation must not be persisted or handed to a player
    expect(bad.statusCode).toBe(500);
    expect(repo.addresses).toHaveLength(0);
    await badDeriver.close();
  });

  it("refuses to boot in production without a secure address deriver", async () => {
    await expect(buildPaymentService({
      env: { ...env, NODE_ENV: "production" }, repo,
      redis: new RedisMock() as unknown as TypeRedis,
    })).rejects.toThrow(/ADDRESS_DERIVER_REQUIRED/);
  });

  it("requires a valid adminId and two distinct approvers before charging", async () => {
    const app = await build();
    const req = await app.inject({
      method: "POST", url: "/v1/payments/withdraw", headers: user,
      payload: { method: "crypto", amount: "5000", destination: { address: "TXYZ" }, idempotencyKey: "w-dual" },
    });
    const id = req.json().data.paymentId;
    const review = (adminId?: string) => app.inject({
      method: "POST", url: `/internal/payments/${id}/review`, headers: service,
      payload: { decision: "approved", ...(adminId ? { adminId } : {}) },
    });

    expect((await review()).statusCode).toBe(400);
    expect((await review("not-a-uuid")).statusCode).toBe(400);
    const first = await review("11111111-1111-4111-8111-111111111111");
    expect(first.statusCode).toBe(200);
    expect((await review("11111111-1111-4111-8111-111111111111")).statusCode).toBe(409);
    const rowBefore = (await repo.findById(id))!;
    expect(rowBefore.firstApproverId).toBe("11111111-1111-4111-8111-111111111111");
    expect(rowBefore.secondApproverId).toBeNull();
    expect(debits).toHaveLength(0);

    const second = await review("22222222-2222-4222-8222-222222222222");
    expect(second.statusCode).toBe(200);
    const rowAfter = (await repo.findById(id))!;
    expect(rowAfter.secondApproverId).toBe("22222222-2222-4222-8222-222222222222");
    expect(debits).toHaveLength(1);
    await app.close();
  });
});
