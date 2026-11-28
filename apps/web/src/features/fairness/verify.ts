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

const TWO_POW_52 = 1n << 52n;
const CRASH_MAX_CENTS = 1_000_000n; // 10000.00x, the shared cap

function centsToMoney(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/**
 * Recompute a crash point in the browser with Web Crypto.
 *
 * This mirrors `computeCrashPoint` from `@gp/shared-types` without importing it:
 * that module uses `node:crypto`, which cannot be bundled into a player client.
 * The 52-bit read is the leading 13 hex characters; the division is done in
 * BigInt so the 2-decimal floor is exact. Both implementations are cross-checked
 * in `fairness-verify.test.ts`.
 */
export async function computeCrashPointBrowser(
  serverSeed: string,
  clientSeed: string,
  nonce: number | string,
  houseEdge = 0.01,
): Promise<string> {
  if (!/^\d+$/.test(String(nonce))) {
    throw new Error("nonce must be a non-negative integer");
  }
  if (!Number.isFinite(houseEdge) || houseEdge < 0 || houseEdge >= 1) {
    throw new Error("house edge must be in [0,1)");
  }
  if (serverSeed.trim() === "") {
    throw new Error("cannot HMAC with an empty key");
  }
  const digest = await hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  const bits = BigInt(`0x${digest.slice(0, 13)}`);
  const edgeBps = BigInt(Math.round((1 - houseEdge) * 10_000));
  const denominator = TWO_POW_52 - bits;
  const cents = (edgeBps * TWO_POW_52) / (100n * denominator);
  if (cents < 100n) return "1.00";
  if (cents > CRASH_MAX_CENTS) return centsToMoney(CRASH_MAX_CENTS);
  return centsToMoney(cents);
}