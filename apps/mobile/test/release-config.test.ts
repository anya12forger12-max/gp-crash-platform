import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertReleaseApiUrl, releaseApiUrl } from "../scripts/require-release-api-url.mjs";

/**
 * The release APK freezes `VITE_API_URL` into the bundle. A signed build with no
 * value (or with an `http://` one) installs fine and then cannot talk to the API
 * at all -- there is no runtime setting to repair it.
 */
describe("release APK API configuration", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gp-release-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes VITE_API_URL from the environment when it is set", () => {
    expect(releaseApiUrl({ VITE_API_URL: "https://api.example.com" }, dir)).toBe(
      "https://api.example.com",
    );
  });

  it("falls back to apps/web/.env.production, quotes and all", () => {
    writeFileSync(join(dir, ".env.production"), 'VITE_APP_VERSION=1\nVITE_API_URL="https://api.example.com"\n');
    expect(releaseApiUrl({}, dir)).toBe("https://api.example.com");
  });

  it("refuses a release build with no API URL", () => {
    expect(() => assertReleaseApiUrl({}, dir)).toThrow(/VITE_API_URL is not set/);
  });

  it("refuses an http:// API URL, which the release manifest blocks anyway", () => {
    expect(() => assertReleaseApiUrl({ VITE_API_URL: "http://10.0.2.2:8080" }, dir)).toThrow(/https/);
  });
});
