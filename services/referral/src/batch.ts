import Decimal from "decimal.js";
import { stableRef } from "@gp/shared-types";
import { withReferrerCreditLock } from "./credit-lock.js";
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

/**
 * Credit every uncredited commission, grouped by referrer, and mark the
 * credited ones.
 *
 * Extracted verbatim from the `setInterval` closure in `index.ts` so the
 * production path itself is what the tests drive. Credit-before-mark order is
 * deliberate: a crash between the two leaves the rows uncredited, and the
 * caller's idempotency key replays the wallet credit instead of paying twice.
 *
 * Throws if the repository fails, leaving the outer `index.ts` catch to log it
 * -- the same behaviour the inline loop had.
 */
export async function runBatchCredit(
  repo: ReferralRepository,
  wallet: BatchWallet,
): Promise<BatchCreditResult> {
  const pending = await repo.listUncredited(500);
  const result: BatchCreditResult = { credited: 0, failed: 0 };
  if (pending.length === 0) return result;

  const byReferrer = new Map<string, CommissionRow[]>();
  for (const row of pending) {
    const list = byReferrer.get(row.referrerId);
    if (list) list.push(row);
    else byReferrer.set(row.referrerId, [row]);
  }

  for (const [referrerId] of byReferrer) {
    await withReferrerCreditLock(referrerId, async () => {
      // Re-read under the lock. A commission inserted after the first read but
      // before this referrer's turn must be paid here; using the stale `rows`
      // from above made the claim path build a different key for the same rows
      // and the wallet paid both credits.
      const rows = (await repo.listUncredited(500)).filter((r) => r.referrerId === referrerId);
      if (rows.length === 0) return;
      const total = sumCommissions(rows);
      const ok = await wallet.credit({
        userId: referrerId,
        amount: total.toFixed(8),
        type: "referral_commission",
        referenceType: "referral",
        referenceId: referrerId,
        idempotencyKey: batchCreditKey(referrerId, rows.map((r) => r.id)),
      });
      if (ok) {
        await repo.markCredited(rows.map((r) => r.id));
        result.credited += 1;
      } else {
        result.failed += 1;
      }
    });
  }
  return result;
}
