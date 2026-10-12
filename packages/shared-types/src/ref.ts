import { createHash } from "node:crypto";

/**
 * A short, opaque, collision-free reference for a dedupe key.
 *
 * Why not a hand-rolled hash: three services each grew their own 32-bit
 * `h * 31 + charCode` digest to derive a reference, and 32 bits is nowhere near
 * enough for a money key. Two of them fed the digest straight into a wallet
 * idempotency key, where a collision is not cosmetic -- see the note in
 * `claimReference` for what that costs. All three were copy-paste shapes of the
 * same mistake, which is the argument for one helper rather than three fixes.
 *
 * The input is length-safe: parts are joined with a NUL, so ("ab","c") and
 * ("a","bc") cannot produce the same digest.
 */
export function stableRef(prefix: string, ...parts: (string | number)[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
  return `${prefix}-${digest}`;
}
