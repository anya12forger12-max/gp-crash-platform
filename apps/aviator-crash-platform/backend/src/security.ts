import { type IncomingMessage } from "node:http";

/* ========================================================================
   Security primitives shared by the REST API and the WebSocket server.

   - trusted client IP extraction (X-Forwarded-For is honored only when a
     proxy is explicitly trusted via TRUST_PROXY)
   - in-memory sliding-window rate limiter
   - failed-auth lockout
   - origin allowlist
   - security headers for API responses
   ======================================================================== */

/**
 * Parse TRUST_PROXY into the value Express expects for "trust proxy".
 *
 * Accepts the Express forms: `true`, a hop count (`1`), or a subnet/name
 * (`loopback`, `10.0.0.0/8`). Defaults to no trust, so a directly reachable
 * backend cannot be tricked by a spoofed X-Forwarded-For header.
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (raw === undefined) return false;
  const value = raw.trim();
  if (value === "" || value === "0" || value.toLowerCase() === "false") return false;
  if (value.toLowerCase() === "true") return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

/**
 * Client IP for a raw HTTP/WebSocket request.
 *
 * Express computes `req.ip` itself from the "trust proxy" setting; the
 * WebSocket upgrade path has no Express middleware, so it uses this helper.
 * With a numeric trust value, the client is the N-th entry from the right of
 * X-Forwarded-For (the socket peer is hop 0 and every proxy appends one).
 */
export function clientIpFromSocket(
  req: Pick<IncomingMessage, "socket" | "headers">,
  trustProxy: boolean | number | string,
): string {
  const remote = req.socket.remoteAddress || "unknown";
  if (trustProxy === false) return remote;
  const header = req.headers["x-forwarded-for"];
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return remote;
  const hops = raw
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (hops.length === 0) return remote;
  if (typeof trustProxy === "number") {
    return hops[Math.max(0, hops.length - trustProxy)] ?? remote;
  }
  return hops[0] ?? remote;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Milliseconds until the oldest hit leaves the window (0 when allowed). */
  retryAfterMs: number;
}

/** Sliding-window rate limiter keyed by IP / player / any string. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    readonly windowMs: number,
    readonly max: number,
    private readonly maxKeys = 20_000,
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    let times = this.hits.get(key);
    if (!times) {
      if (this.hits.size >= this.maxKeys) this.evict(cutoff);
      times = [];
      this.hits.set(key, times);
    }
    while (times.length > 0 && times[0] <= cutoff) times.shift();
    if (times.length >= this.max) {
      return { allowed: false, retryAfterMs: Math.max(1, times[0] + this.windowMs - now) };
    }
    times.push(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  private evict(cutoff: number): void {
    for (const [key, times] of this.hits) {
      if (times.length === 0 || times[times.length - 1] <= cutoff) this.hits.delete(key);
    }
    // Still full of active keys: drop the oldest-inserted entries.
    if (this.hits.size >= this.maxKeys) {
      let toDrop = Math.max(1, Math.floor(this.maxKeys / 10));
      for (const key of this.hits.keys()) {
        this.hits.delete(key);
        if (--toDrop <= 0) break;
      }
    }
  }

  reset(): void {
    this.hits.clear();
  }
}

/**
 * Failed-authentication lockout: after `maxFailures` within `windowMs`, the
 * key is blocked for `blockMs`. A successful auth clears the state.
 */
export class AuthLockout {
  private readonly state = new Map<
    string,
    { failures: number; windowStart: number; blockedUntil: number }
  >();

  constructor(
    readonly maxFailures: number,
    readonly windowMs: number,
    readonly blockMs: number,
    private readonly maxKeys = 20_000,
  ) {}

  /** Milliseconds until the key may try again (0 = not blocked). */
  blockedFor(key: string, now = Date.now()): number {
    const entry = this.state.get(key);
    if (!entry) return 0;
    return entry.blockedUntil > now ? entry.blockedUntil - now : 0;
  }

  recordFailure(key: string, now = Date.now()): void {
    const entry = this.state.get(key);
    if (!entry || now - entry.windowStart > this.windowMs) {
      // Bound the map so spoofed/varied sources cannot exhaust memory.
      if (!entry && this.state.size >= this.maxKeys) {
        const oldest = this.state.keys().next();
        if (!oldest.done) this.state.delete(oldest.value);
      }
      this.state.set(key, { failures: 1, windowStart: now, blockedUntil: 0 });
      return;
    }
    entry.failures += 1;
    if (entry.failures >= this.maxFailures) {
      entry.blockedUntil = now + this.blockMs;
      entry.failures = 0;
      entry.windowStart = now;
    }
  }

  recordSuccess(key: string): void {
    this.state.delete(key);
  }

  reset(): void {
    this.state.clear();
  }
}

/** Comma-separated origin allowlist ("*" allows every origin). */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Whether an Origin header is acceptable. A missing Origin (non-browser
 * clients, same-origin GETs) is allowed; browsers always send it cross-origin.
 */
export function originAllowed(
  origin: string | undefined,
  allowed: string[],
  host?: string,
): boolean {
  if (!origin) return true;
  if (allowed.includes("*")) return true;
  if (allowed.includes(origin)) return true;
  if (host) {
    try {
      if (new URL(origin).host === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Baseline headers for API responses. The API only serves JSON and file
 * downloads, so a deny-all CSP is safe and blocks accidental injection.
 * HSTS is only emitted when the request arrived over TLS (req.secure, which
 * depends on the trusted-proxy setting).
 */
export function applyApiSecurityHeaders(req: { secure?: boolean }, res: {
  setHeader(name: string, value: string): unknown;
}): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}
