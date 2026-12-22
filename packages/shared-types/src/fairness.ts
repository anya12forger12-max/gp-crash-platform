import { createHmac, createHash } from "node:crypto";
import Decimal from "decimal.js";
import { toMoney } from "./money.js";

/**
 * Provably-fair crash point.
 *
 * outcome = HMAC_SHA256(serverSeed, `${clientSeed}:${nonce}`)
 * Take the first 52 bits as an integer `h`; `x = h / 2^52` in [0,1).
 *
 * crash = floor(100 * edge / (1 - x)) / 100,  edge = 1 - house_edge
 *
 * With x uniform, (1-x) is uniform (0,1], so crash >= edge, the crash
 * distribution satisfies P(crash >= m) ~= edge/m, and the house holds
 * `house_edge` on average. e.g. house_edge=0.01 -> ~49.5% of rounds < 2x.
 *
 * The exact same function must run on the client (Web Crypto) and the server
 * so a verifier reproduces the published result.
 */

export const HOUSE_EDGE_DEFAULT = 0.01; // 1% (config key `house_edge`)
export const CRASH_MAX = 10000; // sanity cap so a round cannot output infinity

/** Pure SHA-256 hex digest — the seed *commitment* published before a round (spec: `SHA256(serverSeed)`). */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Commitment published before a round. Spec: SHA256(serverSeed) — must match what a verifier recomputes. */
export function serverSeedHash(serverSeed: string): string {
  return sha256Hex(serverSeed);
}

export function hmacSha256Hex(serverSeed: string, message: string): string {
  return createHmac("sha256", serverSeed).update(message).digest("hex");
}

export function verifyServerSeed(serverSeed: string, commitment: string): boolean {
  return serverSeedHash(serverSeed) === commitment;
}

/**
 * First 52 bits of the hex digest as a Decimal.
 *
 * Reads the leading 7 bytes (56 bits) then drops the low 4 bits so the result
 * is exactly 52 bits and `result / 2^52` lies in [0,1) as the crash formula
 * requires (a 56-bit numerator would push most rounds to x >= 1 -> crash 1.00).
 */
export function first52Bits(hexDigest: string): Decimal {
  const bytes = Buffer.from(hexDigest, "hex");
  let value = new Decimal(0);
  for (let i = 0; i < 7; i += 1) {
    value = value.times(256).plus(bytes[i] ?? 0);
  }
  return value.div(16).floor();
}

export function crashFromBits(bits: Decimal, houseEdge = HOUSE_EDGE_DEFAULT, cap = CRASH_MAX): Decimal {
  const edge = new Decimal(1).minus(new Decimal(houseEdge)); // e.g. 0.99
  const boundary = new Decimal(2).pow(52);
  const x = bits.div(boundary); // [0,1)
  if (x.isZero()) {
    return new Decimal(1.0);
  }
  // Standard crash formula: crash = edge / (1 - x), floored to 2 decimals.
  // 1 - x is uniform (0,1] so crash >= edge, giving the classic ~50% rounds < 2x.
  const crash = edge.div(new Decimal(1).minus(x)).times(100).floor().div(100);
  if (crash.lt(1)) return new Decimal(1.0);
  if (crash.gt(cap)) return new Decimal(cap);
  return crash;
}

/**
 * Compute the crash point for a round. This is the single server-authoritative
 * function and the one the verifier replicates.
 */
export function computeCrashPoint(serverSeed: string, clientSeed: string, nonce: number, houseEdge = HOUSE_EDGE_DEFAULT): Decimal {
  const digest = hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  return crashFromBits(first52Bits(digest), houseEdge);
}

export function crashToMoney(crash: Decimal): string {
  return toMoney(crash);
}

/**
 * round tick multiplier (server-authoritative timing function, also mirrored by the client):
 *   m(t) = floor(100 * e^(0.00006 * t)) / 100   (t in ms)
 */
export function multiplierAtElapsedMs(elapsedMs: number): string {
  const t = Math.max(0, elapsedMs);
  const value = Math.floor(100 * Math.exp(0.00006 * t)) / 100;
  return toMoney(Math.max(1, value));
}