import { BlockList, isIP } from "node:net";

/**
 * A single definition of "the client IP" for every service behind the edge.
 *
 * X-Forwarded-For is client-supplied until a trusted proxy overwrites it. The
 * gateway used to trust it unconditionally, so an operator token bound to one
 * IP could be replayed from any other IP by adding that address to the header,
 * and socket rate limits were equally trivial to sidestep. Treat the socket
 * peer as trusted only when it is a configured proxy; otherwise ignore every
 * forwarding header and use the peer itself.
 */
export const DEFAULT_TRUSTED_PROXIES =
  "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,fc00::/7,fe80::/10";

type Headers = Record<string, unknown>;

function headerString(headers: Headers | undefined, name: string): string | null {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

/** Normalise the forms Node reports so one address has one representation. */
function normaliseIp(value: string | undefined): string | null {
  if (!value) return null;
  let ip = value.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1]!;
  return isIP(ip) ? ip : null;
}

function familyOf(ip: string): "ipv4" | "ipv6" {
  return isIP(ip) === 6 ? "ipv6" : "ipv4";
}

export function parseTrustedProxies(value: string | undefined = DEFAULT_TRUSTED_PROXIES): string[] {
  const tokens = (value ?? DEFAULT_TRUSTED_PROXIES).split(",").map((v) => v.trim()).filter(Boolean);
  return tokens.length > 0 ? tokens : [DEFAULT_TRUSTED_PROXIES];
}

function buildBlockList(tokens: string[]): BlockList {
  const list = new BlockList();
  for (const token of tokens) {
    if (token === "loopback") {
      list.addSubnet("127.0.0.0", 8, "ipv4");
      list.addSubnet("::1", 128, "ipv6");
      continue;
    }
    if (token === "private") {
      list.addSubnet("10.0.0.0", 8, "ipv4");
      list.addSubnet("172.16.0.0", 12, "ipv4");
      list.addSubnet("192.168.0.0", 16, "ipv4");
      list.addSubnet("169.254.0.0", 16, "ipv4");
      list.addSubnet("fc00::", 7, "ipv6");
      list.addSubnet("fe80::", 10, "ipv6");
      continue;
    }
    const [address, prefix] = token.split("/");
    const ip = normaliseIp(address);
    if (!ip) continue;
    if (prefix === undefined) {
      list.addAddress(ip, familyOf(ip));
    } else {
      const bits = Number(prefix);
      if (Number.isInteger(bits) && bits >= 0 && bits <= (familyOf(ip) === "ipv4" ? 32 : 128)) {
        list.addSubnet(ip, bits, familyOf(ip));
      }
    }
  }
  return list;
}

/** True only when `address` itself is one of the configured trusted hops. */
export function isTrustedProxyAddress(
  address: string | undefined,
  tokens: string[] = parseTrustedProxies(),
): boolean {
  const ip = normaliseIp(address);
  if (!ip) return false;
  return buildBlockList(tokens).check(ip, familyOf(ip));
}

/**
 * Resolve the canonical client address. Forwarding headers count only when the
 * immediate peer is a trusted proxy; with nginx overwriting XFF this is the
 * proxy's `$remote_addr`, never something the client typed into a header.
 */
export function canonicalClientIp(
  headers: Headers | undefined,
  socketAddress: string | undefined,
  tokens: string[] = parseTrustedProxies(),
): string {
  const peer = normaliseIp(socketAddress);
  if (!peer) return "unknown";
  if (!isTrustedProxyAddress(peer, tokens)) return peer;

  const forwarded = headerString(headers, "x-forwarded-for");
  if (forwarded) {
    const first = normaliseIp(forwarded.split(",")[0]);
    if (first) return first;
  }
  const real = headerString(headers, "x-real-ip");
  if (real) {
    const first = normaliseIp(real.split(",")[0]);
    if (first) return first;
  }
  return peer;
}
