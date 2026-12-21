import { createHmac, createHash } from "node:crypto";
import Decimal from "decimal.js";
import {
  type GameConfig,
  DEFAULT_CONFIG,
  type CrashPointResult,
  type FairnessVerifyInput,
} from "./types.js";

/* ========================================================================
   Provably fair crash point.
   
   Based on the reference PDFs (§5 of Reference Architecture, §5 of
   Features and How the Backend Works, §7 of Feature Backend Design).
   
   outcome = HMAC_SHA256(serverSeed, `${clientSeed}:${nonce}`)
   Take first 52 bits as integer h; x = h / 2^52 in [0,1).
   
   crash = floor(100 * edge / (1 - x)) / 100, where edge = 1 - house_edge
   
   With x uniform, (1-x) is uniform (0,1], so crash >= edge, giving the
   classic crash distribution: ~50% of rounds crash below 2x with a 1%
   house edge. Instant-crash share (h % (1/house_edge) == 0) funds the house.
   
   The exact same function must run on client and server so a verifier can
   reproduce the published result.
   ======================================================================== */

export const HOUSE_EDGE_DEFAULT = "0.01"; // 1%
export const CRASH_MAX = 10000; // sanity cap

/** Pure SHA-256 hex digest — the seed commitment published before a round. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Commitment published before a round: SHA256(serverSeed). */
export function serverSeedHash(serverSeed: string): string {
  return sha256Hex(serverSeed);
}

export function hmacSha256Hex(serverSeed: string, message: string): string {
  return createHmac("sha256", serverSeed).update(message).digest("hex");
}

export function verifyServerSeed(serverSeed: string, commitment: string): boolean {
  return serverSeedHash(serverSeed) === commitment;
}

/** First 52 bits of the hex digest as a Decimal. */
export function first52Bits(hexDigest: string): Decimal {
  const bytes = Buffer.from(hexDigest, "hex");
  let value = new Decimal(0);
  for (let i = 0; i < 7; i += 1) {
    value = value.times(256).plus(bytes[i] ?? 0);
  }
  return value.div(16).floor();
}

export function crashFromBits(
  bits: Decimal,
  houseEdge = new Decimal(HOUSE_EDGE_DEFAULT),
  cap = CRASH_MAX,
): Decimal {
  const edge = new Decimal(1).minus(houseEdge); // e.g. 0.99
  const boundary = new Decimal(2).pow(52);
  const x = bits.div(boundary); // [0,1)

  if (x.isZero()) {
    return new Decimal(1.0);
  }

  // Standard crash formula: crash = edge / (1 - x), floored to 2 decimals.
  const crash = edge.div(new Decimal(1).minus(x)).times(100).floor().div(100);
  if (crash.lt(1)) return new Decimal(1.0);
  if (crash.gt(cap)) return new Decimal(cap);
  return crash;
}

/**
 * Compute the crash point for a round. This is the single server-authoritative
 * function that the verifier replicates.
 */
export function computeCrashPoint(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  houseEdge = HOUSE_EDGE_DEFAULT,
  cap = CRASH_MAX,
): Decimal {
  const digest = hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  return crashFromBits(first52Bits(digest), new Decimal(houseEdge), cap);
}

/** Format a crash Decimal as a money string (2 decimals). */
export function crashToMoney(crash: Decimal): string {
  return crash.toFixed(2);
}

/**
 * Generate a full crash-point result for a new round: the crash point, the
 * seed commitment, and (for internal storage) the server seed.
 */
export function generateRoundCrashPoint(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  config: GameConfig = DEFAULT_CONFIG,
): CrashPointResult {
  const crash = computeCrashPoint(serverSeed, clientSeed, nonce, config.houseEdge, config.crashMax);
  return {
    crashPoint: crashToMoney(crash),
    seedHash: serverSeedHash(serverSeed),
    serverSeed, // internal only; revealed after crash
    algorithm: "hmac-sha256-v1",
  };
}

/** Verify a crash point from a revealed seed (player-facing verification). */
export function verifyCrashPoint(
  input: FairnessVerifyInput,
  houseEdge = HOUSE_EDGE_DEFAULT,
  cap = CRASH_MAX,
): CrashPointResult {
  const { serverSeed, clientSeed, nonce = 0 } = input;
  const crash = computeCrashPoint(serverSeed, clientSeed, nonce, houseEdge, input.crashMax ?? cap);
  return {
    crashPoint: crashToMoney(crash),
    seedHash: serverSeedHash(serverSeed),
    serverSeed,
    algorithm: "hmac-sha256-v1",
  };
}

/**
 * Round tick multiplier (server-authoritative timing function, mirrored by the
 * client for smooth interpolation):
 *   m(t) = floor(100 * e^(0.00006 * t)) / 100   (t in ms)
 */
export function multiplierAtElapsedMs(elapsedMs: number): string {
  const t = Math.max(0, elapsedMs);
  const value = Math.floor(100 * Math.exp(0.00006 * t)) / 100;
  return Math.max(1, value).toFixed(2);
}
