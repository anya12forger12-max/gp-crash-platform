import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";
import Decimal from "decimal.js";
import { Redis } from "ioredis";
import { createHmac, randomUUID } from "node:crypto";

import { buildWalletService, type WalletService } from "../../services/wallet/src/app.js";
import { PgWalletRepository } from "../../services/wallet/src/repo.js";
import { DoubleEntryLedger } from "../../services/wallet/src/ledger.js";
import { walletEnvSchema } from "../../services/wallet/src/env.js";
import { buildPaymentService } from "../../services/payment/src/app.js";
import { PgPaymentRepository } from "../../services/payment/src/repo.js";
import { paymentEnvSchema } from "../../services/payment/src/env.js";
import { walletCreditKey } from "../../services/payment/src/payment.js";

/**
 * The inbound deposit path, over real HTTP, into the real wallet.
 *
 * Two things are being proved here, and both are things the suite was structurally
 * incapable of proving before.
 *
 * **The signature is verified over the bytes the provider sent.** The route used to verify
 * it against `JSON.stringify(parsedBody)` -- a re-serialisation. The two are identical only
 * when the provider's serializer happens to match ours, and when they differ the HMAC does
 * not match and a legitimate deposit is answered 401 with its money never credited. That is
 * not exotic: Python's `json.dumps` escapes non-ASCII by default, so one accented character
 * in a memo changes the bytes.
 *
 * These requests go out over real HTTP rather than through `app.inject`, for two reasons:
 * a real client is what actually produces bytes that differ from our serialiser, and
 * injecting a raw string body through the test harness is exactly the path that could not be
 * made to work when this was first attempted.
 *
 * **A payment can only be banked once.** Three defences exist and each covers a different
 * failure, so it is worth knowing which is which: a unique `eventId` stops a replay of the
 * *same event*; an idempotent wallet credit keyed on the payment id is the only thing that
 * stops a *second, different event* for a transaction already banked; and "final state
 * first, then credit" means a crash between them leaves a confirmed payment with no credit
 * -- visible to reconciliation -- rather than a credit with no record.
 */
const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
const REDIS_URL = process.env.IT_REDIS_URL;

if (!BASE_IT_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

// the harness exports one IT_DATABASE_URL; every suite derives the schema it needs the
// same way rather than inventing a second variable
const forSchema = (schema: string): string => `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3D${schema}`;

const WALLET_DATABASE_URL = forSchema("wallet");
const PAYMENT_DATABASE_URL = forSchema("payment");

const walletPool = new Pool({ connectionString: WALLET_DATABASE_URL, max: 6 });
const paymentPool = new Pool({ connectionString: PAYMENT_DATABASE_URL, max: 6 });

const SECRET = "local-internal-service-token-0123456789";
// mutable so a test can point the double at the wrong token and prove a wallet
// rejection is reported as credited:false rather than swallowed
let walletToken = SECRET;
const WEBHOOK_SECRET = "integration-webhook-secret-0123456789";
const PLAYER = randomUUID();

let redis: Redis;
let wallet: WalletService;
let payment: Awaited<ReturnType<typeof buildPaymentService>>;
let walletUrl: string;
let paymentUrl: string;

beforeAll(async () => {
  for (const [pool, want] of [[walletPool, "wallet"], [paymentPool, "payment"]] as const) {
    const { rows } = await pool.query<{ s: string }>("SELECT current_schema() AS s");
    if (rows[0]?.s !== want) throw new Error(`expected the ${want} schema, connected to ${rows[0]?.s}`);
  }

  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });

  wallet = await buildWalletService({
    env: walletEnvSchema.parse({
      NODE_ENV: "test", PORT: 3000, DATABASE_URL: WALLET_DATABASE_URL, REDIS_URL, SERVICE_TOKEN: SECRET, LOG_LEVEL: "silent",
    }),
    repo: new PgWalletRepository(walletPool),
    redis,
    ledger: new DoubleEntryLedger(walletPool),
  });
  await wallet.listen({ port: 0, host: "127.0.0.1" });
  const wAddr = wallet.server.address();
  walletUrl = `http://127.0.0.1:${typeof wAddr === "object" && wAddr ? wAddr.port : 0}`;

  payment = await buildPaymentService({
    env: paymentEnvSchema.parse({
      NODE_ENV: "test",
      PORT: 3005,
      DATABASE_URL: PAYMENT_DATABASE_URL,
      REDIS_URL,
      SERVICE_TOKEN: SECRET,
      WALLET_URL: walletUrl,
      CRYPTO_WEBHOOK_SECRET: WEBHOOK_SECRET,
      FIAT_WEBHOOK_SECRET: WEBHOOK_SECRET,
      DEPOSIT_MIN: "10.00000000",
      DEPOSIT_MAX: "100000.00000000",
      CRYPTO_CONFIRMATIONS: "3",
      LOG_LEVEL: "silent",
    }),
    repo: new PgPaymentRepository(paymentPool),
    wallet: {
      // the real wallet, over real HTTP, behind the production boolean contract: the
      // point is what actually lands in the ledger, and what the route reports must be
      // the same shape a deployed payment service would report
      credit: async (input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }) => {
        try {
          const res = await fetch(`${walletUrl}/internal/wallet/credit`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-service-token": walletToken },
            body: JSON.stringify({
              userId: input.userId,
              amount: input.amount,
              type: input.type,
              referenceType: input.referenceType,
              referenceId: input.referenceId,
              idempotencyKey: input.idempotencyKey,
            }),
          });
          return res.ok;
        } catch {
          return false;
        }
      },
      // withdrawals are not exercised here; throwing stubs keep the dep honest
      // against the production type without masking calls this suite never makes
      getBalance: async () => {
        throw new Error("withdrawals are not exercised by this suite");
      },
      debit: async () => {
        throw new Error("withdrawals are not exercised by this suite");
      },
    },
  });
  await payment.listen({ port: 0, host: "127.0.0.1" });
  const pAddr = payment.server.address();
  paymentUrl = `http://127.0.0.1:${typeof pAddr === "object" && pAddr ? pAddr.port : 0}`;
}, 60_000);

afterAll(async () => {
  await payment?.close().catch(() => undefined);
  await wallet?.close().catch(() => undefined);
  redis?.disconnect();
  await walletPool.end();
  await paymentPool.end();
});

/** Post raw bytes, signed over exactly those bytes -- what a real provider does. */
async function postWebhook(raw: string): Promise<{ status: number; body: string }> {
  const signature = createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
  const res = await fetch(`${paymentUrl}/v1/payments/webhook/crypto`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body: raw,
  });
  return { status: res.status, body: await res.text() };
}

/**
 * Every notNull column the migration declares, read off the migration rather than guessed.
 * Crypto webhooks below report ERC20, which is a USDT network; the settlement path now
 * resolves the currency against that network, so an INR row would be a network mismatch.
 */
async function seedPendingPayment(amount: string): Promise<string> {
  const id = randomUUID();
  await paymentPool.query(
    `INSERT INTO payments (id, user_id, direction, method, amount, currency, status, provider, created_at, updated_at)
     VALUES ($1, $2, 'deposit', 'crypto', $3, 'USDT', 'pending', 'testnet', now(), now())`,
    [id, PLAYER, amount],
  );
  return id;
}

/** The balance as the system reports it: read through the ledger, as a caller would. */
async function ledgerBalance(): Promise<Decimal> {
  const res = await fetch(`${walletUrl}/internal/wallet/balances/${PLAYER}`, {
    headers: { "x-service-token": SECRET },
  });
  const body = await res.text();
  const json = JSON.parse(body) as { data?: { balance?: string } };
  if (json.data?.balance === undefined) throw new Error(`no balance in ${body}`);
  return new Decimal(json.data.balance);
}

async function depositMovements(): Promise<number> {
  const { rows } = await walletPool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM wallet_transactions t
       JOIN wallets w ON w.id = t.wallet_id
      WHERE w.user_id = $1 AND t.type = 'deposit'`,
    [PLAYER],
  );
  return Number(rows[0]?.n ?? "0");
}

beforeEach(async () => {
  walletToken = SECRET;
  await walletPool.query("TRUNCATE wallets, wallet_transactions RESTART IDENTITY CASCADE");
  // the ledger tables too: a move writes journal and ledger rows, so leaving them behind
  // makes the next test's move fail on the previous one's leftovers
  await walletPool.query("TRUNCATE journal_lines, journal_entries, ledger_accounts RESTART IDENTITY CASCADE");
  await paymentPool.query("TRUNCATE payments, crypto_addresses, webhook_events RESTART IDENTITY CASCADE");
  // the service's own method, as the sibling money suites use. An earlier version called a
  // guessed HTTP route and swallowed the failure, which turned "the account was never
  // opened" into several unrelated assertion failures.
  await wallet.handleUserRegistered({ userId: PLAYER });
});

describe("a crypto deposit over real HTTP into the real wallet", () => {
  it("credits a confirmed deposit once", async () => {
    const paymentId = await seedPendingPayment("250.00000000");
    const res = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"a".repeat(64)}`,
      amount: "250.00000000", confirmations: 3, network: "ERC20",
    }));
    expect(res.status, res.body).toBe(200);
    expect((await ledgerBalance()).toFixed(8)).toBe("250.00000000");
    expect(await depositMovements()).toBe(1);
  });

  it("accepts a signature over bytes a Python sender would actually put on the wire", async () => {
    /**
     * The defect this file exists for. Python's `json.dumps` escapes non-ASCII by default,
     * so the memo below goes out with `\\u00e9` in it. Re-serialising the parsed body
     * produces `\\u00e9` as well -- but a *different* escape sequence for other scripts, and
     * no whitespace at all, so for any payload that is pretty-printed or carries characters
     * our serialiser renders differently the two byte strings diverge, the HMAC does not
     * match, and a legitimate deposit is answered 401 with no money credited.
     */
    const paymentId = await seedPendingPayment("75.00000000");
    // deliberately hand-built bytes: whitespace, and non-ASCII left as-is
    const raw = `{
  "eventId": "${randomUUID()}",
  "paymentId": "${paymentId}",
  "txHash": "0x${"b".repeat(64)}",
  "amount": "75.00000000",
  "confirmations": 3,
  "network": "ERC20",
  "memo": "caf\u00e9 \u4e2d\u6587"
}`;
    expect(raw).not.toBe(JSON.stringify(JSON.parse(raw)));

    const res = await postWebhook(raw);
    expect(res.status, res.body).toBe(200);
    // and it is not merely accepted -- the money is actually credited
    expect((await ledgerBalance()).toFixed(8)).toBe("75.00000000");
  });

  it("still refuses a body whose bytes changed after signing", async () => {
    /**
     * The reason the signature is worth checking. Verifying the raw bytes is only correct
     * because those bytes are what the MAC covers; a route that fell back to trusting the
     * parsed body would let a tampered field ride through. So the tamper case sits beside
     * the escape case rather than being assumed away.
     */
    const paymentId = await seedPendingPayment("75.00000000");
    const genuine = JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"c".repeat(64)}`,
      amount: "75.00000000", confirmations: 3, network: "ERC20",
    });
    const signature = createHmac("sha256", WEBHOOK_SECRET).update(genuine).digest("hex");
    const tampered = genuine.replace('"amount":"75.00000000"', '"amount":"750000.00000000"');

    const res = await fetch(`${paymentUrl}/v1/payments/webhook/crypto`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-signature": signature },
      body: tampered,
    });
    expect(res.status).toBe(401);
    expect((await ledgerBalance()).toString()).toBe("0");
    expect(await depositMovements()).toBe(0);
  });

  it("does not credit again for a different event about a payment already banked", async () => {
    /**
     * `eventId` does not cover this, and that is the point: a unique event id stops a
     * replay of one event, but a second, distinct event describing the same transaction is
     * ordinary-looking retry traffic -- exactly what a provider emitting per-confirmation
     * events would send once the threshold is passed twice.
     *
     * Only the wallet's idempotency key stops the money moving twice, so this asserts on
     * the ledger rather than on what the webhook reports about itself.
     */
    const paymentId = await seedPendingPayment("250.00000000");
    const confirmed = {
      paymentId, txHash: `0x${"d".repeat(64)}`,
      amount: "250.00000000", confirmations: 3, network: "ERC20",
    };

    await postWebhook(JSON.stringify({ ...confirmed, eventId: randomUUID() }));
    const second = await postWebhook(JSON.stringify({ ...confirmed, eventId: randomUUID(), confirmations: 9 }));
    expect(second.status, second.body).toBe(200);

    expect((await ledgerBalance()).toFixed(8)).toBe("250.00000000");
    expect(await depositMovements()).toBe(1);
  });

  it("refuses to credit when the funds arrived at a different address", async () => {
    /**
     * Every deposit gets its own derived address, so a provider reporting a different one
     * for a payment id is describing money that arrived somewhere else. Crediting it would
     * bank a deposit the player may never have sent, against an address we never handed
     * them.
     *
     * Answered 200 and left uncredited, deliberately: a webhook receiver that answers
     * anything else is retried, and retrying cannot fix this. The event is already recorded,
     * so the mismatch is on record for reconciliation.
     */
    const paymentId = await seedPendingPayment("40.00000000");
    // the address is minted when the player *requests* the deposit, so the payment carries
    // one before any webhook can arrive -- without it there is nothing to compare against
    await paymentPool.query("UPDATE payments SET crypto_address = $2 WHERE id = $1", [paymentId, "0xIssuedForThisPayment"]);
    const res = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"9".repeat(64)}`,
      amount: "40.00000000", confirmations: 3, network: "ERC20",
      address: "0xsomeone-elses-address",
    }));
    expect(res.status, res.body).toBe(200);
    expect(JSON.parse(res.body).data).toMatchObject({ processed: false, reason: "address_mismatch" });
    expect((await ledgerBalance()).toString()).toBe("0");
    expect(await depositMovements()).toBe(0);
  });

  it("accepts a matching address regardless of checksum casing", async () => {
    /**
     * An EVM address's checksum casing is a presentation detail and providers are
     * inconsistent about it, so a case-sensitive comparison would refuse legitimate
     * deposits -- the failure mode being guarded against here, but caused by the guard.
     */
    const paymentId = await seedPendingPayment("40.00000000");
    const issued = "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01";
    await paymentPool.query("UPDATE payments SET crypto_address = $2 WHERE id = $1", [paymentId, issued]);

    const res = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"8".repeat(64)}`,
      amount: "40.00000000", confirmations: 3, network: "ERC20",
      // same address, opposite casing
      address: issued.toLowerCase(),
    }));
    expect(res.status, res.body).toBe(200);
    expect(JSON.parse(res.body).data.credited).toBe(true);
    expect((await ledgerBalance()).toFixed(8)).toBe("40.00000000");
  });

  it("still credits when the provider does not report an address at all", async () => {
    /**
     * Absence is not a mismatch. A provider that simply does not include the field cannot
     * be refused on it, or deposits would stop working against that provider entirely.
     */
    const paymentId = await seedPendingPayment("40.00000000");
    await paymentPool.query("UPDATE payments SET crypto_address = $2 WHERE id = $1", [paymentId, "0xIssuedAddress"]);
    const res = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"7".repeat(64)}`,
      amount: "40.00000000", confirmations: 3, network: "ERC20",
    }));
    expect(res.status, res.body).toBe(200);
    expect(JSON.parse(res.body).data.credited).toBe(true);
  });

  it("does not credit below the confirmation threshold, then credits once", async () => {
    const paymentId = await seedPendingPayment("250.00000000");
    const base = { paymentId, txHash: `0x${"e".repeat(64)}`, amount: "250.00000000", network: "ERC20" };

    await postWebhook(JSON.stringify({ ...base, eventId: randomUUID(), confirmations: 1 }));
    // below the threshold: recorded, not banked
    expect((await ledgerBalance()).toString()).toBe("0");
    expect(await depositMovements()).toBe(0);

    await postWebhook(JSON.stringify({ ...base, eventId: randomUUID(), confirmations: 3 }));
    expect((await ledgerBalance()).toFixed(8)).toBe("250.00000000");
    expect(await depositMovements()).toBe(1);
  });

  it("keys the wallet credit on the payment, so it is stable across events", async () => {
    // the property the whole path leans on, stated directly
    expect(walletCreditKey("pay-1")).toBe(walletCreditKey("pay-1"));
    expect(walletCreditKey("pay-1")).not.toBe(walletCreditKey("pay-2"));
  });

  it("reports credited:false when the wallet rejects the credit, and the next event retries cleanly", async () => {
    /**
     * The crypto path marks the payment confirmed *before* calling the wallet, on purpose:
     * a crash between the two leaves a confirmed payment with no credit -- visible to
     * reconciliation -- never a credit with no record. So a wallet rejection here must
     * answer 200 with credited:false (retrying a 401 cannot fix it), leave the balance
     * untouched, and leave the payment confirmed.
     *
     * The credit is idempotent on the payment id, so a later event for the same payment
     * banks it exactly once the wallet accepts again -- the rejected attempt never wrote a
     * ledger row, so the key was never consumed.
     */
    const paymentId = await seedPendingPayment("90.00000000");
    walletToken = "not-the-service-token";

    const rejected = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"5".repeat(64)}`,
      amount: "90.00000000", confirmations: 3, network: "ERC20",
    }));
    expect(rejected.status, rejected.body).toBe(200);
    expect(JSON.parse(rejected.body).data).toMatchObject({ processed: true, credited: false });
    expect((await ledgerBalance()).toString()).toBe("0");
    expect(await depositMovements()).toBe(0);
    // final state first: the payment is confirmed even though the credit failed
    const { rows } = await paymentPool.query<{ status: string }>(
      "SELECT status FROM payments WHERE id = $1", [paymentId],
    );
    expect(rows[0]?.status).toBe("confirmed");

    // a later event for the same payment banks it: the rejected attempt never wrote a
    // ledger row, so the idempotency key is free and the credit lands exactly once
    walletToken = SECRET;
    const retried = await postWebhook(JSON.stringify({
      eventId: randomUUID(), paymentId, txHash: `0x${"5".repeat(64)}`,
      amount: "90.00000000", confirmations: 6, network: "ERC20",
    }));
    expect(retried.status, retried.body).toBe(200);
    expect(JSON.parse(retried.body).data.credited).toBe(true);
    expect((await ledgerBalance()).toFixed(8)).toBe("90.00000000");
    expect(await depositMovements()).toBe(1);
  });
}, 60_000);
