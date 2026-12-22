import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AuthLockout,
  RateLimiter,
  applyApiSecurityHeaders,
  clientIpFromSocket,
  originAllowed,
  parseAllowedOrigins,
  parseTrustProxy,
} from "../src/security.js";

/* Unit gates for the shared security primitives (proxy trust, rate limits,
   lockouts, origin allowlist, response headers). */

test("parseTrustProxy understands the Express forms", () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(""), false);
  assert.equal(parseTrustProxy("0"), false);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("true"), true);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("2"), 2);
  assert.equal(parseTrustProxy("loopback"), "loopback");
  assert.equal(parseTrustProxy("10.0.0.0/8"), "10.0.0.0/8");
});

test("clientIpFromSocket only trusts X-Forwarded-For when configured", () => {
  const req = (xff?: string | string[]) => ({
    socket: { remoteAddress: "10.0.0.1" },
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
  });

  assert.equal(clientIpFromSocket(req(), false), "10.0.0.1");
  assert.equal(clientIpFromSocket(req("1.2.3.4"), false), "10.0.0.1");
  assert.equal(clientIpFromSocket(req("1.2.3.4"), 1), "1.2.3.4");

  // With one trusted hop, the rightmost entry is the client as the proxy saw it
  // (anything to its left could be spoofed by the client).
  assert.equal(clientIpFromSocket(req("6.6.6.6, 1.2.3.4"), 1), "1.2.3.4");
  assert.equal(clientIpFromSocket(req("6.6.6.6, 1.2.3.4"), 2), "6.6.6.6");
  assert.equal(clientIpFromSocket(req("9.9.9.9"), 3), "9.9.9.9");

  assert.equal(clientIpFromSocket(req(""), 1), "10.0.0.1");
  assert.equal(clientIpFromSocket(req("  "), true), "10.0.0.1");
  assert.equal(clientIpFromSocket(req(["1.1.1.1", "2.2.2.2"]), 1), "1.1.1.1");
});

test("RateLimiter enforces a sliding window per key", () => {
  const limiter = new RateLimiter(1000, 3);
  const t0 = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(limiter.check("a", t0).allowed, true);
  const blocked = limiter.check("a", t0);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 1000);

  // Other keys have their own budget.
  assert.equal(limiter.check("b", t0).allowed, true);
  // The window slides: once the oldest hit expires, a slot frees up.
  assert.equal(limiter.check("a", t0 + 1001).allowed, true);
});

test("RateLimiter keeps its key map bounded", () => {
  const limiter = new RateLimiter(60_000, 1, 10);
  for (let i = 0; i < 200; i++) limiter.check(`key-${i}`, 1000 + i);
  // Still functional after eviction pressure.
  assert.equal(limiter.check("fresh", 2000).allowed, true);
  limiter.reset();
  assert.equal(limiter.check("fresh", 2000).allowed, true);
});

test("AuthLockout blocks after repeated failures and clears on success", () => {
  const lockout = new AuthLockout(3, 60_000, 120_000);
  const t0 = 5_000_000;

  lockout.recordFailure("ip", t0);
  lockout.recordFailure("ip", t0 + 1);
  assert.equal(lockout.blockedFor("ip", t0 + 2), 0);

  lockout.recordFailure("ip", t0 + 2);
  assert.equal(lockout.blockedFor("ip", t0 + 3), 119_999);
  assert.equal(lockout.blockedFor("ip", t0 + 200_000), 0);

  // Failures outside the window do not accumulate.
  lockout.recordFailure("ip2", t0);
  lockout.recordFailure("ip2", t0 + 61_000);
  assert.equal(lockout.blockedFor("ip2", t0 + 61_001), 0);

  // A success resets the counter.
  lockout.recordFailure("ip3", t0);
  lockout.recordFailure("ip3", t0 + 1);
  lockout.recordSuccess("ip3");
  lockout.recordFailure("ip3", t0 + 2);
  assert.equal(lockout.blockedFor("ip3", t0 + 3), 0);
});

test("origin allowlist handles wildcards, exact matches and same-host", () => {
  assert.equal(originAllowed(undefined, []), true);
  assert.equal(originAllowed("https://evil.example", []), false);
  assert.equal(originAllowed("https://evil.example", ["*"]), true);
  assert.equal(originAllowed("https://ok.example", ["https://ok.example"]), true);
  assert.equal(originAllowed("https://ok.example", ["https://other.example"]), false);
  assert.equal(originAllowed("http://127.0.0.1:3000", [], "127.0.0.1:3000"), true);
  assert.equal(originAllowed("http://127.0.0.1:3001", [], "127.0.0.1:3000"), false);
  assert.equal(originAllowed("not a url", [], "host"), false);
});

test("parseAllowedOrigins trims and drops empty entries", () => {
  assert.deepEqual(parseAllowedOrigins(undefined), []);
  assert.deepEqual(parseAllowedOrigins(" a ,, b , "), ["a", "b"]);
});

test("API headers are defensive and HSTS only follows TLS", () => {
  const make = () => {
    const headers = new Map<string, string>();
    return { headers, res: { setHeader: (k: string, v: string) => headers.set(k, v) } };
  };

  const plain = make();
  applyApiSecurityHeaders({ secure: false }, plain.res);
  assert.equal(plain.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(plain.headers.get("X-Frame-Options"), "DENY");
  assert.match(plain.headers.get("Content-Security-Policy") ?? "", /default-src 'none'/);
  assert.equal(plain.headers.get("Strict-Transport-Security"), undefined);

  const tls = make();
  applyApiSecurityHeaders({ secure: true }, tls.res);
  assert.match(tls.headers.get("Strict-Transport-Security") ?? "", /max-age=/);
});
