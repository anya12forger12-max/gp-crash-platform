import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { batchCreditKey, runBatchCredit, sumCommissions, type BatchWallet } from "../src/batch.js";
import type { CommissionRow } from "../src/repo.js";
import { walletCreditOutcome } from "../src/wallet-credit.js";
import { FakeReferralRepository } from "./fake-repo.js";

/** Mirrors `wallet_transactions.idempotency_key varchar(128)` + unique. */
const KEY_COLUMN_LIMIT = 128;

const row = (overrides: Partial<CommissionRow>): CommissionRow => ({
  id: randomUUID(),
  referrerId: randomUUID(),
  referredId: randomUUID(),
  betId: randomUUID(),
  roundId: randomUUID(),
  tierLevel: 1,
  amount: "1.00000000",
  credited: false,
  createdAt: new Date().toISOString(),
  ...overrides,
});

/** The single credit call, or a clear failure instead of a possible `undefined`. */
const onlyCall = (calls: Array<{ userId: string; amount: string; idempotencyKey: string }>) => {
  const call = calls[0];
  if (!call) throw new Error("expected a wallet credit call");
  if (calls.length !== 1) throw new Error(`expected exactly one credit call, got ${calls.length}`);
  return call;
};

/** A wallet double that enforces the same key-length limit Postgres does. */
const walletDouble = () => {
  const calls: Array<{ userId: string; amount: string; idempotencyKey: string }> = [];
  const credit: BatchWallet["credit"] = async (input) => {
    calls.push(input);
    if (input.idempotencyKey.length > KEY_COLUMN_LIMIT) return "rejected";
    return "credited";
  };
  return { credit, calls };
};

describe("batchCreditKey", () => {
  it("stays inside the wallet's 128-char key column for any batch size", () => {
    // The old derivation concatenated every commission id: 88 chars for one
    // row, 125 for two, and 162 for three -- past the column from the third
    // commission on, and ~18.5 KB at listUncredited's 500-row limit.
    const ids = Array.from({ length: 500 }, () => randomUUID());
    const key = batchCreditKey(randomUUID(), ids);
    expect(key.length).toBeLessThanOrEqual(KEY_COLUMN_LIMIT);
    expect(key.length).toBeLessThan(64);
  });

  it("is stable across a retry of the same batch, whatever order it arrives in", () => {
    const referrerId = randomUUID();
    const ids = Array.from({ length: 40 }, () => randomUUID());
    expect(batchCreditKey(referrerId, ids)).toBe(batchCreditKey(referrerId, [...ids].reverse()));
  });

  it("is distinct for a different batch, a different referrer, or a partial batch", () => {
    const referrerId = randomUUID();
    const other = randomUUID();
    const ids = Array.from({ length: 5 }, () => randomUUID());

    const key = batchCreditKey(referrerId, ids);
    expect(batchCreditKey(referrerId, [...ids.slice(1)])).not.toBe(key);
    expect(batchCreditKey(other, ids)).not.toBe(key);
    // a replay must hit the *same* key or the wallet would pay again
    expect(batchCreditKey(referrerId, [...ids])).toBe(key);
  });
});

describe("sumCommissions", () => {
  it("adds money exactly where JavaScript floats do not", () => {
    // Three commissions whose float sum rounds one ulp of 1e-8 away from the
    // true total: 27113951.38414709 vs 27113951.38414708. On a batch of any
    // meaningful size that is money credited from the wrong pocket.
    const rows = [
      { amount: "8690927.60226963" },
      { amount: "8778794.62991199" },
      { amount: "9644229.15196546" },
    ];
    const floatTotal = rows.reduce((acc, r) => acc + Number(r.amount), 0).toFixed(8);
    expect(floatTotal).toBe("27113951.38414709");

    const total = sumCommissions(rows);
    expect(total.toFixed(8)).toBe("27113951.38414708");
  });

  it("emits a fixed 8-decimal string", () => {
    expect(sumCommissions([{ amount: "1" }, { amount: "0.5" }]).toFixed(8)).toBe("1.50000000");
  });
});

describe("walletCreditOutcome", () => {
  it("distinguishes a definite refusal from a lost response", () => {
    expect(walletCreditOutcome({ ok: true, status: 200 })).toBe("credited");
    expect(walletCreditOutcome({ ok: false, status: 422 })).toBe("rejected");
    // These all leave money state unknown: the wallet may have committed first.
    for (const status of [408, 409, 429, 500, 502, 503]) {
      expect(walletCreditOutcome({ ok: false, status })).toBe("ambiguous");
    }
  });
});

describe("runBatchCredit", () => {
  let repo: FakeReferralRepository;
  let wallet: ReturnType<typeof walletDouble>;

  beforeEach(() => {
    repo = new FakeReferralRepository();
    wallet = walletDouble();
  });

  it("credits a referrer's third and later commissions instead of blocking forever", async () => {
    // Three rows is exactly where the concatenated key crossed varchar(128):
    // the wallet rejected it, markCredited never ran, and every later tick
    // rebuilt the same oversized key from the same still-uncredited rows.
    const referrerId = randomUUID();
    repo.commissions.push(
      row({ referrerId, amount: "10.00000000" }),
      row({ referrerId, amount: "20.00000000" }),
      row({ referrerId, amount: "30.00000000" }),
    );

    const result = await runBatchCredit(repo, wallet);

    expect(result).toEqual({ credited: 1, failed: 0 });
    expect(wallet.calls).toHaveLength(1);
    expect(onlyCall(wallet.calls).idempotencyKey.length).toBeLessThanOrEqual(KEY_COLUMN_LIMIT);
    expect(onlyCall(wallet.calls).amount).toBe("60.00000000");
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
  });

  it("pays a 500-row backlog that the old key could never have expressed", async () => {
    const referrerId = randomUUID();
    for (let i = 0; i < 500; i++) repo.commissions.push(row({ referrerId, amount: "0.25000000" }));

    const result = await runBatchCredit(repo, wallet);

    expect(result).toEqual({ credited: 1, failed: 0 });
    expect(onlyCall(wallet.calls).idempotencyKey.length).toBeLessThanOrEqual(KEY_COLUMN_LIMIT);
    expect(onlyCall(wallet.calls).amount).toBe("125.00000000");
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
  });

  it("groups referrers separately and credits each exactly once", async () => {
    const a = randomUUID();
    const b = randomUUID();
    repo.commissions.push(
      row({ referrerId: a, amount: "1.00000000" }),
      row({ referrerId: a, amount: "2.00000000" }),
      row({ referrerId: b, amount: "4.00000000" }),
    );

    const result = await runBatchCredit(repo, wallet);

    expect(result).toEqual({ credited: 2, failed: 0 });
    expect(wallet.calls).toHaveLength(2);
    const byUser = new Map(wallet.calls.map((c) => [c.userId, c.amount]));
    expect(byUser.get(a)).toBe("3.00000000");
    expect(byUser.get(b)).toBe("4.00000000");
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
  });

  it("leaves rows uncredited when the wallet refuses, so the next tick retries them", async () => {
    const referrerId = randomUUID();
    repo.commissions.push(
      row({ referrerId, amount: "1.00000000" }),
      row({ referrerId, amount: "2.00000000" }),
      row({ referrerId, amount: "3.00000000" }),
    );
    const rejecting: BatchWallet = { credit: async () => "rejected" };

    const first = await runBatchCredit(repo, rejecting);
    expect(first).toEqual({ credited: 0, failed: 1 });
    expect(repo.commissions.some((c) => c.credited)).toBe(false);

    // same rows still pending -> identical key, so a wallet replay cannot double-pay
    const keyBefore = batchCreditKey(referrerId, repo.commissions.map((c) => c.id));
    const second = await runBatchCredit(repo, wallet);
    expect(second).toEqual({ credited: 1, failed: 0 });
    expect(onlyCall(wallet.calls).idempotencyKey).toBe(keyBefore);
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
  });

  it("does not pay C1 twice when its wallet reply was lost and C2 arrives", async () => {
    const referrerId = randomUUID();
    const c1 = row({ referrerId, amount: "10.00000000" });
    repo.commissions.push(c1);

    // Model Wallet's own idempotency ledger: a key is paid exactly once, but
    // the HTTP response for the first commit never reaches the caller.
    const walletPaid = new Map<string, string[]>();
    const calls: Array<{ idempotencyKey: string; amount: string }> = [];
    let first = true;
    const flaky: BatchWallet = {
      credit: async (input) => {
        calls.push({ idempotencyKey: input.idempotencyKey, amount: input.amount });
        const paid = walletPaid.get(input.idempotencyKey) ?? [];
        walletPaid.set(input.idempotencyKey, paid);
        if (paid.length === 0) {
          paid.push(input.amount);
          if (first) {
            first = false;
            return "ambiguous";
          }
        }
        return "credited";
      },
    };

    const firstRun = await runBatchCredit(repo, flaky);
    expect(firstRun).toEqual({ credited: 0, failed: 1 });
    const k1 = calls[0]!.idempotencyKey;
    // An ambiguous outcome must NOT release the claim: the stored key is the
    // only thing tying a retry to the payment Wallet already made.
    expect(repo.commissions[0]!.creditKey).toBe(k1);
    expect(repo.commissions[0]!.creditClaimedAt).not.toBeNull();

    const c2 = row({ referrerId, amount: "7.00000000" });
    repo.commissions.push(c2);
    // Age the in-flight claim past the retry window; C2 has no key at all.
    repo.commissions[0]!.creditClaimedAt = new Date(Date.now() - 61_000).toISOString();

    const replay = await runBatchCredit(repo, flaky);
    expect(replay).toEqual({ credited: 1, failed: 0 });
    expect(calls[1]!.idempotencyKey).toBe(k1);
    expect(calls[1]!.amount).toBe("10.00000000");
    expect(walletPaid.get(k1)).toEqual(["10.00000000"]);
    expect(repo.commissions.find((c) => c.id === c1.id)!.credited).toBe(true);
    expect(repo.commissions.find((c) => c.id === c2.id)!.credited).toBe(false);

    const next = await runBatchCredit(repo, flaky);
    expect(next).toEqual({ credited: 1, failed: 0 });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.idempotencyKey).not.toBe(k1);
    expect(calls[2]!.amount).toBe("7.00000000");
    expect(walletPaid.get(calls[2]!.idempotencyKey)).toEqual(["7.00000000"]);
    expect(repo.commissions.every((c) => c.credited)).toBe(true);
  });

  it("returns immediately when there is nothing to credit", async () => {
    expect(await runBatchCredit(repo, wallet)).toEqual({ credited: 0, failed: 0 });
    expect(wallet.calls).toHaveLength(0);
  });
});
