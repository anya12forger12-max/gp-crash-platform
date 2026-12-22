import { describe, it, expect } from "vitest";
import { createHash, createHmac } from "node:crypto";

import { serverSeedHash, hmacSha256Hex } from "@gp/shared-types";
import { sha256Hex, hmacSha256Hex as browserHmac, verifyServerSeed } from "../src/features/fairness/verify.js";

/**
 * The browser verifier against the server's own implementation.
 *
 * The app advertised "Provably fair" on the splash screen, showed a truncated
 * server-seed hash in the crash UI, and linked to `/fairness/verify` -- which
 * rendered a "not ready" placeholder. `apps/web/src` contained no hashing at all, so
 * nothing verified anything: the commitment was displayed and never checked.
 *
 * The verifier therefore has to be implemented twice -- Web Crypto in the browser,
 * `node:crypto` on the server -- because sharing one would mean bundling Node's
 * crypto into a player-facing bundle. Two implementations can drift, and the drift
 * is invisible until a player verifies an honest seed and is told the game is
 * rigged. These vectors are the guard: they are the server's real functions, not
 * hand-copied constants.
 */

const SEEDS = [
  "a",
  "a",
  "server-seed-0001",
  "0123456789abcdef0123456789abcdef",
  "with spaces and punctuation !@#$%^&*()",
  "ünïcödé-sëéd-🌱",
  "x".repeat(1024),
];

describe("the browser's Web Crypto agrees with the server's node:crypto", () => {
  for (const seed of SEEDS) {
    it(`computes the same commitment for ${JSON.stringify(seed.slice(0, 24))}`, async () => {
      expect(await sha256Hex(seed)).toBe(serverSeedHash(seed));
      expect(await sha256Hex(seed)).toBe(createHash("sha256").update(seed).digest("hex"));
    });

    it(`computes the same HMAC for ${JSON.stringify(seed.slice(0, 24))}`, async () => {
      expect(await browserHmac(seed, "round:1")).toBe(hmacSha256Hex(seed, "round:1"));
      expect(await browserHmac(seed, "round:1")).toBe(
        createHmac("sha256", seed).update("round:1").digest("hex"),
      );
    });
  }

  it("records the one divergence: Web Crypto refuses a zero-length HMAC key", async () => {
    /**
     * Not a skipped check -- a recorded one. Node's `createHmac` accepts an empty
     * key; Web Crypto throws `DataError`. The server never issues an empty seed, so
     * there is nothing for the two to agree about, but the boundary is asserted so
     * that if it ever becomes reachable it fails with the browser's own explanation
     * rather than an opaque DataError inside WebCrypto.
     */
    expect(createHmac("sha256", "").update("round:1").digest("hex")).toMatch(/^[0-9a-f]{64}$/);
    await expect(browserHmac("", "round:1")).rejects.toThrow(/empty key/i);
  });

  it("matches the published digest format the service requires", async () => {
    for (const seed of SEEDS) {
      expect(await sha256Hex(seed)).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("verifying a revealed seed against a published commitment", () => {
  it("accepts the genuine seed", async () => {
    const seed = "server-seed-0001";
    const result = await verifyServerSeed(seed, serverSeedHash(seed));
    expect(result.ok).toBe(true);
    expect(result.computed).toBe(result.expected);
    expect(result.problem).toBeUndefined();
  });

  it("rejects a seed that does not match, which is the whole point", async () => {
    const result = await verifyServerSeed("server-seed-9999", serverSeedHash("server-seed-0001"));
    expect(result.ok).toBe(false);
    expect(result.computed).not.toBe(result.expected);
  });

  it("rejects a one-character alteration", async () => {
    const seed = "server-seed-0001";
    const tampered = `${seed.slice(0, -1)}${seed.endsWith("1") ? "2" : "1"}`;
    expect((await verifyServerSeed(tampered, serverSeedHash(seed))).ok).toBe(false);
  });

  it("distinguishes 'did not verify' from 'could not check'", async () => {
    // a missing or malformed commitment must never read as a pass, and must say why
    const noSeed = await verifyServerSeed("", serverSeedHash("x"));
    expect(noSeed.ok).toBe(false);
    expect(noSeed.problem).toMatch(/no revealed seed/i);

    const badCommitment = await verifyServerSeed("server-seed-0001", "not-a-digest");
    expect(badCommitment.ok).toBe(false);
    expect(badCommitment.problem).toMatch(/64-character SHA-256/i);

    // an unavailable digest API is also "could not check", never a silent pass
    const original = globalThis.crypto;
    try {
      Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
      const unchecked = await verifyServerSeed("server-seed-0001", serverSeedHash("server-seed-0001"));
      expect(unchecked.ok).toBe(false);
      expect(unchecked.problem).toMatch(/Web Crypto is unavailable/i);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: original, configurable: true });
    }
  });

  it("normalises an upper-case commitment rather than being stricter than the service", async () => {
    // the service lower-cases on write precisely so a case-sensitive comparison
    // cannot skip the check. A verifier that rejected upper case would refuse honest
    // seeds and read to a player as "the game is rigged".
    const seed = "server-seed-0001";
    const commitment = serverSeedHash(seed);
    expect((await verifyServerSeed(seed, commitment.toUpperCase())).ok).toBe(true);
    expect((await verifyServerSeed(seed, commitment)).ok).toBe(true);
    // ...while a genuinely different seed still fails at either casing
    expect((await verifyServerSeed("server-seed-9999", commitment.toUpperCase())).ok).toBe(false);
  });
});