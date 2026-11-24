// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The built SPA is often served as static files (including the APK's local
// assets), where no server can attach a CSP header. The meta policy in
// index.html is therefore the real boundary, and must stay restrictive.
import configFactory from "../vite.config.js";

type ConfigResult = {
  define?: Record<string, string>;
};

const production = configFactory({ command: "build", mode: "production" }) as unknown as ConfigResult;
const development = configFactory({ command: "serve", mode: "development" }) as unknown as ConfigResult;

function policy(cfg: ConfigResult): string {
  const raw = cfg.define?.["import.meta.env.VITE_APP_CSP"];
  if (!raw) throw new Error("no CSP was defined");
  return JSON.parse(raw) as string;
}

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

describe("SPA content security policy", () => {
  it("ships a policy in both modes", () => {
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("%VITE_APP_CSP%");
    expect(policy(production).length).toBeGreaterThan(80);
  });

  it("allows only the hashed pre-paint theme script inline in production", () => {
    const csp = policy(production);
    const scriptSrc = csp.match(/script-src ([^;]*)/)?.[1] ?? "";
    expect(scriptSrc.startsWith("'self' 'sha256-")).toBe(true);
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toContain("unsafe-eval");

    const script = html.match(/<script id="theme-bootstrap">([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    const hash = createHash("sha256").update(script ?? "", "utf8").digest("base64");
    expect(csp).toContain(`'sha256-${hash}'`);
  });

  it("blocks arbitrary destinations and plugin/object injection", () => {
    const csp = policy(production);
    for (const directive of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "upgrade-insecure-requests",
    ]) {
      expect(csp).toContain(directive);
    }
    // connect-src must not be a blanket `https:`: only pinned origins are added.
    const connect = csp.match(/connect-src ([^;]*)/)?.[1] ?? "";
    expect(connect.startsWith("'self'")).toBe(true);
    expect(connect).not.toContain("https: ");
  });

  it("keeps dev HMR working without weakening the production policy", () => {
    expect(policy(development)).toContain("'unsafe-inline'");
    expect(policy(development)).not.toContain("upgrade-insecure-requests");
  });
});
