/**
 * Client-side provable-fairness verification, in the browser.
 *
 * The server publishes a commitment before a round -- `SHA256(serverSeed)`, from
 * `packages/shared-types` -- and reveals the server seed afterwards. A player can
 * then recompute the commitment from the revealed seed and check it matches, which
 * is what makes the claim "provably fair" mean anything rather than read as
 * reassurance.
 *
 * Two things make this honest rather than decorative, and both are easy to get wrong:
 *
 * 1. **This is Web Crypto, not Node's `node:crypto`.** The shared implementation
 *    cannot be reused here: it imports `node:crypto`, which does not exist in a
 *    browser, and bundling a Node shim to work around that would mean the verifier
 *    is not the verifier anyone can run independently. So the two implementations
 *    are deliberately independent, and `fairness-verify.test.ts` cross-checks the
 *    browser one against the server's own `serverSeedHash` on real vectors. If the
 *    two ever diverge, honest seeds start being rejected -- which is exactly the
 *    failure a player would report as "the game is rigged", so it has to be caught by
 *    a test rather than in production.
 *
 * 2. **The comparison is on the full digest.** Nothing here decides an outcome or
 *    moves money; it reports whether a revealed seed matches the commitment that was
 *    published before the round. A player running this on their own machine is the
 *    point, not a server-side guard.
 */

const encoder = new TextEncoder();

/** Lower-case hex, the same shape the server stores. */
function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) {
    throw new Error(
      "Web Crypto is unavailable, so the seed cannot be verified. " +
        "Refusing to report a result rather than implying the check passed.",
    );
  }
  return c.subtle;
}

/** `SHA256(text)` as lower-case hex. Mirrors the server's `sha256Hex`. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await subtle().digest("SHA-256", encoder.encode(text));
  return toHex(new Uint8Array(digest));
}

/**
 * `HMAC-SHA256(key, message)` as lower-case hex. Mirrors the server's `hmacSha256Hex`.
 *
 * One documented divergence: Web Crypto refuses a zero-length key with a bare
 * `DataError`, while Node's `createHmac` accepts one. Rather than let that surface as
 * an opaque error, it is refused here with a message that says what happened. The
 * server never issues an empty seed, so this is a boundary rather than a case two
 * implementations must agree on -- and the cross-check test records the divergence
 * instead of quietly skipping it.
 */
export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  if (key === "") {
    throw new Error("cannot HMAC with an empty key");
  }
  const cryptoKey = await subtle().importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await subtle().sign("HMAC", cryptoKey, encoder.encode(message));
  return toHex(new Uint8Array(sig));
}

/** The commitment the server published for a round: `SHA256(serverSeed)`. */
export async function commitmentFor(serverSeed: string): Promise<string> {
  return sha256Hex(serverSeed);
}

export interface VerifyResult {
  ok: boolean;
  /** the digest this browser computed from the supplied seed */
  computed: string;
  /** the commitment that was published before the round */
  expected: string;
  /** present only when the check could not be performed at all */
  problem?: string;
}

/**
 * Check a revealed seed against the commitment published for the round.
 *
 * Returns `ok: false` with a `problem` when the inputs are unusable, so the caller
 * cannot mistake "I could not check this" for "this did not verify". Those are very
 * different answers to a player deciding whether to trust a result.
 */
export async function verifyServerSeed(serverSeed: string, commitment: string): Promise<VerifyResult> {
  const expected = commitment.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    return {
      ok: false,
      computed: "",
      expected,
      problem: "the published commitment is not a 64-character SHA-256 hex digest",
    };
  }
  if (serverSeed.trim() === "") {
    return { ok: false, computed: "", expected, problem: "no revealed seed was supplied" };
  }

  let computed: string;
  try {
    computed = await commitmentFor(serverSeed);
  } catch (err) {
    return {
      ok: false,
      computed: "",
      expected,
      problem: err instanceof Error ? err.message : "the digest could not be computed",
    };
  }

  return { ok: computed === expected, computed, expected };
}

/* -------------------------------------------------------------------------- */
/* Full round verification: commitment + crash point                          */
/* -------------------------------------------------------------------------- */

const TWO_POW_52 = 1n << 52n;
/** `CRASH_MAX` in shared-types is 10000; keep the same sanity cap here. */
const MAX_CRASH_CENTS = 1_000_000n;

/** Exact decimal-to-ratio conversion: house edge is configuration, not a float. */
function decimalRatio(value: string | number, label: string): { numerator: bigint; denominator: bigint } {
  const text = typeof value === "number" ? String(value) : value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new Error(`${label} must be a non-negative decimal`);
  }
  const [whole, fraction = ""] = text.split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole ?? "0") * denominator + BigInt(fraction || "0");
  return { numerator, denominator };
}

function formatCents(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/**
 * Normalise a published crash point to cents. Server values are 2dp, but API
 * rows also appear as `3.5` or `3.50000000`, so those must compare equal. Any
 * non-zero digit beyond 2dp is a real mismatch and is not rounded away.
 */
function multiplierCents(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if ([...fraction.slice(2)].some((digit) => digit !== "0")) return null;
  const cents = fraction.padEnd(2, "0").slice(0, 2);
  return BigInt(match[1] ?? "0") * 100n + BigInt(cents);
}

export interface CrashPointResult {
  /** SHA-256 of the revealed server seed, for the commitment comparison. */
  commitment: string;
  /** HMAC-SHA256(serverSeed, `${clientSeed}:${nonce}`). */
  hmac: string;
  /** First 52 bits of the HMAC, as a decimal integer string. */
  bits: string;
  /** The recomputed multiplier, identical to the server's 2dp decimal string. */
  crashPoint: string;
}

/**
 * Reproduce the server's crash point in the browser, with BigInt arithmetic.
 *
 * `packages/shared-types` uses Decimal on the server; importing it here would
 * pull a Node crypto dependency into the player bundle. Rewriting the maths with
 * BigInt is deliberate, and `fairness-verify.test.ts` cross-checks it against
 * the server function for every vector rather than trusting the translation.
 */
export async function recomputeCrashPoint(input: {
  serverSeed: string;
  clientSeed: string;
  nonce: string | number;
  houseEdge?: string | number;
}): Promise<CrashPointResult> {
  if (input.serverSeed.trim() === "") throw new Error("no revealed server seed was supplied");
  const nonce = String(input.nonce).trim();
  if (!/^\d+$/.test(nonce)) throw new Error("nonce must be a non-negative integer");
  const edge = decimalRatio(input.houseEdge ?? "0.01", "house edge");
  if (edge.numerator >= edge.denominator) throw new Error("house edge must be less than 1");

  const hmac = await hmacSha256Hex(input.serverSeed, `${input.clientSeed}:${nonce}`);
  // 13 hex digits are exactly 52 bits; this is the same leading-52-bit window
  // the server takes from the digest.
  const bits = BigInt(`0x${hmac.slice(0, 13)}`);
  const remaining = TWO_POW_52 - bits;
  // floor(100 * (1 - edge) * 2^52 / (2^52 - r)) -- integer division is the floor.
  let cents = (100n * (edge.denominator - edge.numerator) * TWO_POW_52) / (edge.denominator * remaining);
  if (cents < 100n) cents = 100n;
  if (cents > MAX_CRASH_CENTS) cents = MAX_CRASH_CENTS;

  return {
    commitment: await commitmentFor(input.serverSeed),
    hmac,
    bits: bits.toString(),
    crashPoint: formatCents(cents),
  };
}

export interface RoundVerifyResult {
  ok: boolean;
  commitmentOk: boolean;
  crashPointOk: boolean;
  expectedCommitment: string;
  expectedCrashPoint: string;
  computed?: CrashPointResult;
  /** Present when the check could not be completed, never a silent pass. */
  problem?: string;
}

/**
 * Verify both halves of a revealed round: the seed matches the commitment
 * published before betting closed, *and* that seed derives the published crash
 * point. Checking only the hash proves the seed was not swapped; checking only
 * the multiplier does not prove the seed was the one committed to.
 */
export async function verifyRound(input: {
  serverSeed: string;
  clientSeed: string;
  nonce: string | number;
  houseEdge?: string | number;
  expectedCommitment: string;
  expectedCrashPoint: string;
}): Promise<RoundVerifyResult> {
  const expectedCommitment = input.expectedCommitment.trim().toLowerCase();
  const expectedCrashPoint = input.expectedCrashPoint.trim();
  if (!/^[0-9a-f]{64}$/.test(expectedCommitment)) {
    return {
      ok: false,
      commitmentOk: false,
      crashPointOk: false,
      expectedCommitment,
      expectedCrashPoint,
      problem: "the published commitment is not a 64-character SHA-256 hex digest",
    };
  }
  if (multiplierCents(expectedCrashPoint) === null) {
    return {
      ok: false,
      commitmentOk: false,
      crashPointOk: false,
      expectedCommitment,
      expectedCrashPoint,
      problem: "no published crash point was supplied to compare",
    };
  }

  let computed: CrashPointResult;
  try {
    computed = await recomputeCrashPoint(input);
  } catch (err) {
    return {
      ok: false,
      commitmentOk: false,
      crashPointOk: false,
      expectedCommitment,
      expectedCrashPoint,
      problem: err instanceof Error ? err.message : "the crash point could not be recomputed",
    };
  }

  const commitmentOk = computed.commitment === expectedCommitment;
  const crashPointOk = multiplierCents(computed.crashPoint) === multiplierCents(expectedCrashPoint);
  const problems: string[] = [];
  if (!commitmentOk) problems.push("the revealed seed does not match the recorded commitment");
  if (!crashPointOk) problems.push("the recomputed crash point does not match the published result");
  return {
    ok: commitmentOk && crashPointOk,
    commitmentOk,
    crashPointOk,
    expectedCommitment,
    expectedCrashPoint,
    computed,
    ...(problems.length ? { problem: problems.join("; ") } : {}),
  };
}