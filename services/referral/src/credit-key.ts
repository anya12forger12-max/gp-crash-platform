import { stableRef } from "@gp/shared-types";

/**
 * The one wallet idempotency key for a referrer's uncredited commission set.
 *
 * The claim route used to derive `referral-claim:<user>:<hash>` while the timer
 * derived `referral-batch:<user>:<hash>`. Both selected the same rows, so a
 * race (or a crash between credit and mark) let the wallet see two different
 * keys for one commission and pay it twice. One derivation, shared by both
 * paths, makes the wallet's own dedupe the final settlement boundary.
 *
 * Sorting makes the key stable regardless of row order; stableRef keeps it
 * inside the wallet's varchar(128) column for any batch size.
 */
export function referralCreditKey(referrerId: string, commissionIds: readonly string[]): string {
  return stableRef("referral-commission", referrerId, [...commissionIds].sort().join(","));
}
