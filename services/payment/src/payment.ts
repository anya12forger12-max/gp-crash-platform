import Decimal from "decimal.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createHash } from "node:crypto";

/** Payment status values from 03_DATABASE.md. */
export type PaymentStatus =
  | "pending"
  | "confirmed"
  | "awaiting_approval"
  | "awaiting_second_approval"
  | "approved"
  | "rejected"
  | "failed"
  | "completed"
  /** Terminal: a withdrawal was debited but the approval could not be committed. */
  | "needs_reconciliation";

export const DEPOSIT_STATUSES: readonly PaymentStatus[] = ["pending", "confirmed", "failed"];

export function isPaymentStatus(value: unknown): value is PaymentStatus {
  return typeof value === "string" && (
    ["pending", "confirmed", "awaiting_approval", "awaiting_second_approval", "approved", "rejected", "failed", "completed", "needs_reconciliation"] as string[]
  ).includes(value);
}

/**
 * A withdrawal is held for human review at or above the threshold, otherwise it
 * is auto-approved. OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md §D makes the
 * risk score the decider in the full system; the threshold is the simple
 * equivalent that the admin dashboard's review queue consumes.
 */
export function withdrawalStatus(amount: string, threshold: string): PaymentStatus {
  const amt = toDecimal(amount);
  const limit = toDecimal(threshold);
  if (amt.lte(0)) return "failed";
  return amt.gte(limit) ? "awaiting_approval" : "approved";
}

function toDecimal(value: string): Decimal {
  try {
    const d = new Decimal(value);
    return d.isFinite() ? d : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
}

/** Canonical money string: 8dp, never a float. */
export function normaliseAmount(value: string): string {
  return toDecimal(value).toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

export function isPositiveAmount(value: string): boolean {
  return toDecimal(value).gt(0);
}

/**
 * HMAC-SHA256 signature check for provider webhooks (02_API.md: "HMAC signature
 * validated"). Compared in constant time so a mismatching signature cannot be
 * discovered byte by byte.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Derive a deterministic, collision-resistant deposit address label.
 *
 * A production deployment uses real BIP-44 HD derivation (financial prompt §A);
 * here the address is a one-way function of (user, coin, network, index) so it is
 * stable, unique per user, and never leaks the user id in the clear.
 */
export function deriveDepositAddress(
  userId: string,
  coin: string,
  network: string,
  index: number,
  seed: string,
): string {
  const material = createHash("sha256")
    .update(`${seed}|${userId}|${coin}|${network}|${index}`)
    .digest("hex");
  // keep it address-shaped and visibly network-scoped
  const net = canonicalNetwork(network);
  const prefix = net === "TRC20" ? "T" : net === "BTC" ? "bc1q" : net === "SOL" ? "So1" : "0x";
  return prefix + material.slice(0, 38);
}

/** Coin/network pairs we accept, so a typo cannot mint an unspendable address. */
export const SUPPORTED_COINS: Record<string, { networks: string[]; minAmount: string }> = {
  BTC: { networks: ["BTC"], minAmount: "0.0001" },
  ETH: { networks: ["ETH", "TRC20"], minAmount: "0.01" },
  USDT: { networks: ["TRC20", "ERC20"], minAmount: "5" },
  SOL: { networks: ["SOL"], minAmount: "0.1" },
};

export function resolveNetwork(coin: string, network: string): { coin: string; network: string } | null {
  const spec = SUPPORTED_COINS[coin.toUpperCase()];
  if (!spec) return null;
  const net = network.toUpperCase();
  if (!spec.networks.includes(net)) return null;
  return { coin: coin.toUpperCase(), network: net };
}

/**
 * The fiat checkout providers the player app actually offers. This value is
 * interpolated into the redirect URL's hostname, so accepting arbitrary client
 * input would turn any deposit request into an open redirect: a provider like
 * `evil.com/x` produces `https://pay.evil.com/x.example/checkout/...`.
 */
export const FIAT_PROVIDERS = ["p2p", "upi"] as const;
export type FiatProvider = (typeof FIAT_PROVIDERS)[number];

export function resolveFiatProvider(value: unknown): FiatProvider | null {
  return typeof value === "string" && (FIAT_PROVIDERS as readonly string[]).includes(value)
    ? (value as FiatProvider)
    : null;
}

/**
 * Canonical network spelling. The provider config and the network names we
 * advertise use different words for the same chain ("TRX" vs "TRC20"), so both
 * are folded onto one key. Without this a TRC20 deposit silently got a 3
 * confirmation requirement instead of 20.
 */
const NETWORK_ALIASES: Record<string, string> = { TRX: "TRC20", TRC20: "TRC20", ERC20: "ERC20", BSC: "BSC", BEP20: "BSC" };

export function canonicalNetwork(network: string): string {
  const upper = network.trim().toUpperCase();
  return NETWORK_ALIASES[upper] ?? upper;
}

/** Confirmation depth required before a deposit may credit the wallet. */
export function isFullyConfirmed(confirmations: number, network: string, required: Record<string, number>): boolean {
  return confirmations >= (required[canonicalNetwork(network)] ?? 3);
}

/**
 * Idempotency key for the wallet leg. Derived from the payment id rather than a
 * counter so a retried credit replays the same key against the wallet.
 */
export function walletCreditKey(paymentId: string): string {
  return `deposit:${paymentId}`;
}

/**
 * The wallet idempotency key a withdrawal's debit must carry.
 *
 * Derived from the payment id, so a retried request, a re-sent approval or an operator
 * clicking twice cannot take the money out twice. The payment id is the one identifier
 * that exists for exactly this withdrawal.
 */
export function withdrawalDebitKey(paymentId: string): string {
  return `withdrawal:${paymentId}`;
}

/**
 * The wallet idempotency key for the compensating credit when a withdrawal was
 * taken but the approval transition could not be committed. Derived from the
 * payment id so a reconciliation retry cannot reverse the same debit twice.
 */
export function withdrawalReversalKey(paymentId: string): string {
  return `withdrawal-reversal:${paymentId}`;
}

/**
 * Whether a withdrawal reached an approved state without a human looking at it.
 *
 * `withdrawalStatus` approves anything below the review threshold immediately, so those
 * requests are charged where they are made. Anything still awaiting approval is charged on
 * the review decision instead.
 */
export function isAutoApproved(status: string): boolean {
  return status === "approved";
}

/**
 * Whether a reported deposit address is the one issued for this payment.
 *
 * Each deposit gets its own derived address, so a provider reporting a *different* address
 * for a payment id is either confused or is describing money that arrived somewhere else.
 * Crediting anyway would bank a deposit the player may never have sent, against an address
 * we did not hand them -- and if two players' events were ever crossed up, it would bank
 * one player's funds to the other.
 *
 * Case-insensitive, because an EVM address's checksum casing is a presentation detail and
 * providers are inconsistent about it; a case-sensitive compare would refuse legitimate
 * deposits.
 *
 * `null` when there is nothing to compare against -- a provider that does not report an
 * address at all, or a payment with no issued address -- so absence never becomes a refusal.
 * Only a positive mismatch refuses.
 */
export function depositAddressMatches(issued: string | null | undefined, reported: string | null | undefined): boolean | null {
  const a = (issued ?? "").trim().toLowerCase();
  const b = (reported ?? "").trim().toLowerCase();
  if (!a || !b) return null;
  return a === b;
}
