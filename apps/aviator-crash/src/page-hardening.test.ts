import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** Static hosts cannot set headers, so the page carries its own defence. */
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

describe("legacy client page hardening", () => {
  it("forbids Referer leakage of the ?cert= JWT", () => {
    expect(html).toMatch(/<meta\s+name="referrer"\s+content="no-referrer"/);
  });

  it("asks caches not to store a page loaded with a session token", () => {
    expect(html).toMatch(/http-equiv="Cache-Control"[^>]*no-store/);
    expect(html).toMatch(/http-equiv="Pragma"[^>]*no-cache/);
  });

  it("ships a restrictive CSP that still allows the Unity WebGL runtime", () => {
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1];
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("object-src 'none'");
    // Inline scripts would let an injected payload read the in-memory token.
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });
});
