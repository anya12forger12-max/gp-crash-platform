import { normalizeIp, parseTrustedProxies } from "@gp/config";

/**
 * CIDR-aware peer checks for the single-hop proxy allowlist.
 *
 * `@gp/config` represents trusted peers as an exact-match Set, which is exactly
 * what Fastify's `trustProxy` and `clientIpFromRequest` need. A Docker bridge
 * address is not stable enough to enumerate, so deployments configure a CIDR
 * (e.g. 172.16.0.0/12) instead. This module resolves that CIDR against the
 * *immediate* socket peer only: a peer inside the range is granted trust for
 * that one request by adding its own address to the Set. Every other peer gets
 * the exact-match Set unchanged, so a client-supplied X-Forwarded-For can
 * never promote itself to a trusted client address.
 *
 * IPv4 CIDRs are the deployment shape; IPv6 and IPv4-mapped loopback keep
 * working as exact literals through `normalizeIp`/`parseTrustedProxies`.
 * A malformed entry simply never matches (fail closed).
 */
function ipv4ToInt(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let bits = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    bits = ((bits << 8) | octet) >>> 0;
  }
  return bits;
}

function matchesCidr(peer: string, entry: string): boolean {
  const [network, prefixRaw, ...extra] = entry.split("/");
  if (extra.length > 0 || !network || prefixRaw === undefined) return false;
  if (!/^\d{1,2}$/.test(prefixRaw)) return false;
  const prefix = Number(prefixRaw);
  const address = ipv4ToInt(peer);
  const base = ipv4ToInt(network);
  if (address === null || base === null || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return ((address & mask) >>> 0) === ((base & mask) >>> 0);
}

function entries(configured: string): string[] {
  return configured.split(",").map((v) => v.trim()).filter((v) => v.length > 0);
}

/** True only when the immediate peer is an allowlisted literal or inside an allowlisted CIDR. */
export function isTrustedProxyPeer(configured: string | undefined, peer: string | undefined): boolean {
  const normalized = normalizeIp(peer ?? "");
  if (!normalized) return false;
  const literal = parseTrustedProxies(configured);
  if (literal.has(normalized)) return true;
  return entries(configured ?? "").some((entry) => entry.includes("/") && matchesCidr(normalized, entry));
}

/**
 * Exact-match Set to hand to `clientIpFromRequest`. The peer is added only when
 * it passed the CIDR check above, preserving the single-hop rule: headers from
 * any other caller are ignored and the socket peer is returned unchanged.
 */
export function trustedProxySetFor(configured: string | undefined, peer: string | undefined): ReadonlySet<string> {
  const literal = parseTrustedProxies(configured);
  const normalized = normalizeIp(peer ?? "");
  if (!normalized || literal.has(normalized)) return literal;
  if (entries(configured ?? "").some((entry) => entry.includes("/") && matchesCidr(normalized, entry))) {
    return new Set([...literal, normalized]);
  }
  return literal;
}
