import Decimal from "decimal.js";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Payment status values from 03_DATABASE.md. */
export type PaymentStatus =
  | "pending"
  | "confirmed"
  | "awaiting_approval"
  | "awaiting_second_approval"
  | "approved"
  | "rejected"
  | "failed"
  | "completed";

export const DEPOSIT_STATUSES: readonly PaymentStatus[] = ["pending", "confirmed", "failed"];

export function isPaymentStatus(value: unknown): value is PaymentStatus {
  return typeof value === "string" && (
    ["pending", "confirmed", "awaiting_approval", "awaiting_second_approval", "approved", "rejected", "failed", "completed"] as string[]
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
 * Secure deposit-address derivation.
 *
 * A deposit address is money: it must be an address on the real chain, produced
 * by a custodian that holds the corresponding private key (an HD wallet or a
 * KMS/HSM), from a per-user/per-coin derivation path. Hashing a service token
 * into an address-shaped string does not create a spendable address -- it just
 * makes an unspendable placeholder that looks like one, and any funds a player
 * sends there are lost. There is deliberately no in-process fallback:
 * `buildPaymentService` refuses to start in production without a real deriver,
 * and refuses to issue addresses at all when one is not configured.
 *
 * A BIP-44-style `m/44'/coin'/account'/0/index` deriver is the expected
 * implementation. No BIP-32/39 library is available to this service in the
 * workspace lockfile, so this package defines the seam and the caller supplies
 * an implementation backed by the custody/KMS system. Adding a dependency or
 * inventing elliptic-curve math here would be out of scope and unsafe.
 */
export interface AddressDeriver {
  derive(input: { userId: string; coin: string; network: string; index: number }): Promise<string> | string;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BECH32_DATA = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/; // BIP-173 charset; excludes 'b','i','o','1'

/**
 * Reject anything that is not a syntactically valid address for the chain.
 * This is a format check, not a checksum: the custody system remains
 * responsible for producing an address it can actually spend from.
 */
export function isValidDepositAddress(coin: string, network: string, address: string): boolean {
  const net = canonicalNetwork(network);
  const value = address.trim();
  if (net === "BTC") {
    return /^bc1q[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{38}$/.test(value) && BECH32_DATA.test(value.slice(4));
  }
  if (net === "TRC20") return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value) && BASE58.test(value);
  if (net === "SOL") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && BASE58.test(value);
  if (net === "ETH" || net === "ERC20") return /^0x[0-9a-fA-F]{40}$/.test(value);
  // Unknown network/coin: never pass an unverifiable address through.
  return false;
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
