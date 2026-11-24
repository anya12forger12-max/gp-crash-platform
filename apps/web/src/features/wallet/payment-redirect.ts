/**
 * Redirect validation for fiat deposits.
 *
 * The API is not trusted to choose where the browser navigates: a compromised
 * gateway response (or a bug in a provider integration) must not be able to
 * send a signed-in player to a lookalike checkout. Only the exact HTTPS hosts
 * used by the payment service for its `p2p` and `upi` providers are accepted.
 *
 * This is a client-side backstop, not a substitute for the server-side provider
 * allowlist; it deliberately fails closed for any unknown host, port, userinfo,
 * query string or path shape.
 */
const PROVIDER_HOSTS: Record<string, string> = {
  p2p: "pay.p2p.example",
  upi: "pay.upi.example",
};

const EXPECTED_HOSTS = new Set(Object.values(PROVIDER_HOSTS));

export function isAllowedPaymentRedirect(rawUrl: string, provider?: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") return false;
  if (url.username || url.password || url.port) return false;
  if (!EXPECTED_HOSTS.has(host)) return false;
  // The service builds /checkout/<payment id>; reject extra path trickery and
  // anything that could carry a token or tracking payload in a query/hash.
  if (!/^\/checkout\/[A-Za-z0-9_-]+$/.test(url.pathname)) return false;
  if (url.search || url.hash) return false;
  if (provider && PROVIDER_HOSTS[provider.toLowerCase()] !== host) return false;
  return true;
}
