/**
 * The three states a wallet credit call can actually end in.
 *
 * A boolean was not enough here. `false` covered both a wallet that definitively
 * refused an idempotency key (no money moved) and a timeout/network failure after
 * the wallet had already committed the credit. Releasing the commission claim on
 * the latter minted a *new* key for the next batch, so Wallet dedupe could no
 * longer stop the first commission being paid twice.
 */
export type WalletCreditOutcome = "credited" | "rejected" | "ambiguous";

export interface WalletCreditInput {
  userId: string;
  amount: string;
  type: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
}

export interface WalletCreditClient {
  credit(input: WalletCreditInput): Promise<WalletCreditOutcome>;
}

/**
 * Classify an HTTP response from `POST /internal/wallet/credit`.
 *
 * Only a 2xx confirms money moved. A plain 4xx (e.g. 422) is a definite refusal:
 * the wallet never wrote a ledger row, so the claim may be released and retried.
 * Timeouts, connection failures, 408/409/429 and every 5xx are ambiguous: the
 * commit may have happened before the response was lost. Those must keep their
 * `credit_key` so the stale-claim path replays the identical wallet idempotency
 * key instead of deriving one from a different commission set.
 */
export function walletCreditOutcome(response: { ok: boolean; status: number }): WalletCreditOutcome {
  if (response.ok) return "credited";
  if (response.status >= 500 || [408, 409, 429].includes(response.status)) return "ambiguous";
  return "rejected";
}
