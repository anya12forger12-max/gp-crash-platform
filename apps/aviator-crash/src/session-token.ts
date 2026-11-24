/**
 * Legacy `?cert=<JWT>` session handoff.
 *
 * The original Aviator client joins the realtime socket without a handshake
 * token and sends its JWT in `enterRoom`; the gateway verifies that JWT before
 * the socket joins any room (see docs/DECISIONS.md, "Aviator protocol adapter").
 * Changing that wire format needs server work outside this package, so the
 * legacy parameter is still accepted — but it is now treated as a one-shot
 * handoff rather than a value that lives in the address bar.
 *
 * Hardening applied here:
 *  - the parameter is read and deleted from history synchronously at module
 *    load, before React or any analytics can see it (the old code waited for a
 *    useEffect, leaving the JWT in the URL for the first render);
 *  - the secret is kept only in this module's memory, never in localStorage /
 *    sessionStorage, and is discarded after a short TTL;
 *  - the page itself asks browsers not to send a Referer (see public/index.html).
 *
 * Residual risk: the JWT is still a bearer token delivered in a URL and the
 * gateway cannot yet redeem a short-lived single-use ticket for one. A TLS
 * terminator or proxy that logs request URLs will therefore see it. The proper
 * fix is a ticket-exchange endpoint; see docs/DECISIONS.md.
 */

const CERT_PARAM = "cert";
/** Long enough to survive a slow WebView cold start, short enough to bound replay. */
const TICKET_TTL_MS = 15 * 60 * 1000;

interface SessionTicket {
  token: string;
  capturedAt: number;
}

let ticket: SessionTicket | null = null;

/** A compact JWT: three base64url segments. Reject junk before it reaches the socket. */
function looksLikeJwt(value: string): boolean {
  if (value.length < 40 || value.length > 8192) return false;
  const parts = value.split(".");
  return parts.length === 3 && parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part));
}

function scrubCertFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(CERT_PARAM)) return;
    url.searchParams.delete(CERT_PARAM);
    const query = url.searchParams.toString();
    window.history.replaceState(window.history.state, "", url.pathname + (query ? `?${query}` : "") + url.hash);
  } catch {
    // A non-browser test runtime (or a locked-down WebView) has no history API;
    // the in-memory copy is still the only one this module creates.
  }
}

/** Runs at import time, before any component can read `window.location`. */
function capture(): void {
  if (typeof window === "undefined") return;
  let raw: string | null = null;
  try {
    raw = new URLSearchParams(window.location.search).get(CERT_PARAM);
  } catch {
    raw = null;
  }
  if (raw && looksLikeJwt(raw)) ticket = { token: raw, capturedAt: Date.now() };
  // Always scrub, including malformed values: even a rejected payload must not
  // stay in history or be copied from the address bar.
  scrubCertFromUrl();
}

capture();

/** The token for `enterRoom`, or null when no valid ticket was handed over. */
export function sessionToken(): string | null {
  if (!ticket) return null;
  if (Date.now() - ticket.capturedAt > TICKET_TTL_MS) {
    ticket = null;
    return null;
  }
  return ticket.token;
}

/** Called when the user leaves the game so a stale ticket is not reused in-page. */
export function clearSessionToken(): void {
  ticket = null;
}
