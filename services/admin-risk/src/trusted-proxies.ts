import { normalizeIp, parseTrustedProxies } from "@gp/config";

/**
 * CIDR-aware peer checks for the single-hop proxy allowlist.
 *
 * Mirrors the gateway's helper (the two services cannot share code without a
 * new workspace dependency): nginx on the Docker bridge has a dynamic address,
 * so the deployment config uses a CIDR. Only the immediate socket peer is
 * matched against it; forwarding headers stay unusable from every other peer.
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

export function isTrustedProxyPeer(configured: string | undefined, peer: string | undefined): boolean {
  const normalized = normalizeIp(peer ?? "");
  if (!normalized) return false;
  const literal = parseTrustedProxies(configured);
  if (literal.has(normalized)) return true;
  return entries(configured ?? "").some((entry) => entry.includes("/") && matchesCidr(normalized, entry));
}

export function trustedProxySetFor(configured: string | undefined, peer: string | undefined): ReadonlySet<string> {
  const literal = parseTrustedProxies(configured);
  const normalized = normalizeIp(peer ?? "");
  if (!normalized || literal.has(normalized)) return literal;
  if (entries(configured ?? "").some((entry) => entry.includes("/") && matchesCidr(normalized, entry))) {
    return new Set([...literal, normalized]);
  }
  return literal;
}
