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