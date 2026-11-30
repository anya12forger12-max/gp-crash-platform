import Decimal from "decimal.js";
import { stableRef } from "@gp/shared-types";
import { defaultCreditLock, type CreditLock } from "./credit-lock.js";
import type { CommissionRow, ReferralRepository } from "./repo.js";

/**
 * The wallet client shape the batch credit loop needs.
 *
 * Declared here rather than imported from `index.ts` so the loop can be driven
 * by a test double: this path runs on a timer inside the service entrypoint,
 * which made it untestable -- and that is precisely why the two defects it used
 * to carry survived every prior audit.
 */
export interface BatchWallet {
  credit(input: {
    userId: string;
    amount: string;
    type: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
  }): Promise<boolean>;
}

/**
 * The wallet idempotency key for one referrer's batch of commissions.
 *
 * This used to concatenate every commission id:
 * `referral-batch:<36-char referrerId>:<uuid>,<uuid>,...` is 88 characters for
 * one commission, 125 for two, and **162 for three** -- past the wallet
 * schema's `idempotency_key varchar(128)`. From the third uncredited
 * commission onward the wallet rejected the credit, `markCredited` never ran,
 * and because the key is derived from the same still-uncredited rows the next
 * timer tick rebuilt the identical oversized key and failed identically for
 * ever. That is a permanent payout block for any referrer who accrues three
 * commissions between ticks, and the backlog only grows behind it.
 *
 * `listUncredited(500)` groups up to 500 rows, so the old expression could
 * reach ~18.5 KB for a single wallet call.
 *
 * The keyed claim path in `app.ts` was fixed for exactly this shape (its
 * comment quotes 162 chars for three commissions); the batch path kept the
 * original concatenation. One hashed derivation now serves both concerns:
 * stable for a retry of the same batch, distinct for a different one, fixed
 * length for any batch size.
 */
export function batchCreditKey(referrerId: string, commissionIds: string[]): string {
  return stableRef("referral-batch", referrerId, [...commissionIds].sort().join(","));
}

/**
 * Sum a batch of commissions to an exact 8-decimal money total.
 *
 * This used to be `rows.reduce((acc, r) => acc + Number(r.amount), 0)` -- the
 * JavaScript float sum that `app.ts` documents as a money bug it removed from
 * the claim path. Float error accumulates as batches grow, and it is not
 * always invisible after `toFixed(8)`: summing fifty realistic 8-decimal
 * commissions can round to a total one ulp of `1e-8` away from the true one,
 * which over a large balance is money moved from the wrong pocket. Money is
 * `NUMERIC(20,8)` and must be added as `Decimal`.
 */
export function sumCommissions(rows: readonly Pick<CommissionRow, "amount">[]): Decimal {
  return rows.reduce((acc, row) => acc.plus(row.amount), new Decimal(0));
}

export interface BatchCreditResult {
  credited: number;
  failed: number;
}

export interface ReferrerCreditOutcome {
  status: "empty" | "unavailable" | "ok";
  total: string;
  count: number;
}

/**
 * Credit a referrer from a durable attempt, shared by the HTTP claim and the
 * timer batch. Once the attempt exists, its stored key/amount/rows are reused
 * until the commission rows are marked credited, whatever new commissions
 * arrive in the meantime.
 */
export async function creditReferrerAttempt(
  repo: ReferralRepository,
  wallet: BatchWallet,
  referrerId: string,
  limit = 500,
): Promise<ReferrerCreditOutcome> {
  const existing = await repo.getPendingAttempt(referrerId);
  let attempt = existing;
  if (!attempt) {
    const rows = await repo.listUncreditedForReferrer(referrerId, limit);
    if (rows.length === 0) return { status: "empty", total: "0.00000000", count: 0 };
    const created = await repo.createAttempt({
      referrerId,
      idempotencyKey: batchCreditKey(referrerId, rows.map((r) => r.id)),
      commissionIds: rows.map((r) => r.id),
      amount: sumCommissions(rows).toFixed(8),
    });
    if (!created) {
      // Another caller owns this payout (unique key / one pending attempt).
      return { status: "unavailable", total: "0.00000000", count: 0 };
    }
    attempt = created;
  }

  const credited = await wallet.credit({
    userId: referrerId,
    amount: attempt.amount,
    type: "referral_commission",
    referenceType: "referral",
    referenceId: referrerId,
    idempotencyKey: attempt.idempotencyKey,
  });
  if (!credited) {
    // Leave the attempt pending. A retry replays this exact key.
    return { status: "unavailable", total: attempt.amount, count: attempt.commissionIds.length };
  }
  await repo.markCredited(attempt.commissionIds);
  await repo.markAttemptSettled(attempt.id);
  return { status: "ok", total: attempt.amount, count: attempt.commissionIds.length };
}

/**
 * Credit every uncredited commission, grouped by referrer, and mark the
 * credited ones.
 *
 * Extracted from the `setInterval` closure in `index.ts` so the production
 * path itself is what the tests drive. The durable attempt pins the wallet key
 * before the call: a crash between credit and mark replays that exact key
 * instead of deriving a fresh one from a changed pending set.
 *
 * Throws if the repository fails, leaving the outer `index.ts` catch to log it
 * -- the same behaviour the inline loop had.
 */
export async function runBatchCredit(
  repo: ReferralRepository,
  wallet: BatchWallet,
  creditLock: CreditLock = defaultCreditLock(),
): Promise<BatchCreditResult> {
  const pending = await repo.listUncredited(500);
  const result: BatchCreditResult = { credited: 0, failed: 0 };
  if (pending.length === 0) return result;

  const referrerIds = [...new Set(pending.map((row) => row.referrerId))];
  for (const referrerId of referrerIds) {
    try {
      const outcome = await creditLock.withReferrerLock(referrerId, () =>
        creditReferrerAttempt(repo, wallet, referrerId, 500),
      );
      // "empty" is not a failure: another caller already claimed the rows.
      if (outcome.status === "ok" || outcome.status === "empty") result.credited += 1;
      else result.failed += 1;
    } catch {
      // A busy lock leaves the rows pending; the next tick retries them.
      result.failed += 1;
    }
  }
  return result;
}
