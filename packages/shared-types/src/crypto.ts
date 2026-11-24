import { timingSafeEqual } from "node:crypto";

/**
 * Constant-time string comparison.
 *
 * Three services had their own "timing safe" implementation (auth's timingSafeEq,
 * admin-risk's timingSafeEqualHex, a local wrapper in payment) while seven
 * service-token comparisons across six services used plain `===` / `!==`, which
 * leaks the token byte-by-byte through response timing. One shared
 * implementation, used everywhere, is the only way that stays true.
 *
 * `timingSafeEqual` requires equal-length inputs, and it genuinely throws on
 * length mismatch rather than returning false -- so the length is compared first.
 * That is a deliberate trade: the length of a bearer token is not the secret, and
 * a short-circuit there removes the only way this helper can throw mid-request.
 */
export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // still burn a comparison so a length mismatch is not measurably faster
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/** Constant-time compare of two hex digests of equal expected length. */
export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return safeEqual(a.toLowerCase(), b.toLowerCase());
}

/**
 * Read a service token from a header bag and compare it in constant time.
 *
 * The single call every internal endpoint should use, so no service is tempted to
 * hand-roll `req.headers["x-service-token"] !== env.SERVICE_TOKEN`.
 */
export function serviceTokenOk(
  // Fastify types req.headers as Record<string, unknown>, so the loose type is
  // accepted here and narrowed below rather than forcing a cast at every call
  // site -- a helper that is awkward to call gets bypassed.
  headers: Record<string, unknown> | Headers,
  expected: string,
  headerName = "x-service-token",
): boolean {
  const raw: unknown =
    headers instanceof Headers
      ? headers.get(headerName)
      : headers && typeof headers === "object"
        ? (headers as Record<string, unknown>)[headerName]
        : undefined;
  const token = Array.isArray(raw) ? raw[0] : raw;
  // a non-string here (a number, an object) must be a clean refusal, never a
  // coercion into something that could compare equal
  if (typeof token !== "string" || token.length === 0) return false;
  return safeEqual(token, expected);
}

