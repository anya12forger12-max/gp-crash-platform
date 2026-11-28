import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import config from "../capacitor.config.js";

/**
 * The Capacitor shell that becomes the shipped APK.
 *
 * This package produces a real artifact -- `apk:release` assembles an APK that
 * `pnpm -r build` gates -- and it had no tests at all. Worse, it had no `test`
 * script either, so `pnpm -r test` skipped it and reported success: the silent
 * skip that `pnpm -r dev` used to perform, in the same workspace, one level over.
 *
 * There is no application source here by design. `webDir` points at the web app's
 * build, so this package's entire surface is its configuration -- and several of
 * those fields are security properties of a WebView holding a real-money session.
 * They are not "settings", they are the difference between a hardened shell and a
 * debuggable one, and nothing was asserting any of them.
 */

const ROOT = resolve(import.meta.dirname, "..");

describe("the Android shell that ships as an APK", () => {
  it("points webDir at the web app, and that app is the thing that gets built", () => {
    /**
     * Structural, deliberately: whether `dist/` happens to exist right now is a
     * build-order question, not a property of this config, and a test that depended
     * on it would fail in CI purely because CI runs tests before builds.
     *
     * The build-order half is handled where it belongs -- `apk:release` now builds
     * the web app before syncing, because this package has no source of its own and
     * would otherwise package whatever happened to be lying around.
     */
    const webDir = resolve(ROOT, config.webDir);
    expect(webDir).toBe(resolve(ROOT, "..", "web", "dist"));
    const webPkg = JSON.parse(readFileSync(resolve(webDir, "..", "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(webPkg.scripts?.build).toBeTruthy();
    expect(webPkg.scripts?.build).toContain("vite build");
  });

  it("keeps WebView debugging off", () => {
    /**
     * `webContentsDebuggingEnabled` is a devtools switch on a live WebView. With it
     * on, anyone who can plug a device into a machine reads the DOM, the
     * localStorage session and every in-page token of an authenticated player.
     */
    expect(config.android?.webContentsDebuggingEnabled).toBe(false);
  });

  it("keeps mixed content off, so the shell cannot load plaintext into an https page", () => {
    // allowMixedContent lets an http:// subresource load inside an https:// WebView,
    // which downgrades the guarantees of the origin the session runs under
    expect(config.android?.allowMixedContent).toBe(false);
  });

  it("serves over https, not a plaintext scheme", () => {
    // a http scheme changes the origin, which breaks secure-context assumptions and
    // any storage partitioning the web app relies on
    expect(config.server?.androidScheme).toBe("https");
  });

  it("declares an appId that is a legal Android package name", () => {
    const appId = config.appId ?? "";
    expect(appId).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
    // a released package id cannot be changed later without becoming a different app
    expect(appId).toBe("com.gp.crash");
    expect(config.appName).toBeTruthy();
  });

  it("does not point CapacitorHttp at a proxy that would bypass the origin", () => {
    // CapacitorHttp rewrites requests to go through the native layer, which changes
    // cookie and CORS behaviour. It is off deliberately; leaving it on is a silent
    // change to how every authenticated request is made.
    const plugins = (config.plugins ?? {}) as Record<string, { enabled?: boolean }>;
    if (plugins.CapacitorHttp) expect(plugins.CapacitorHttp.enabled).toBe(false);
  });

  it("keeps OTA in manual mode so only checksum-verified bundles install", () => {
    // Automatic Capgo updates would bypass the SPA's SHA-256 gate. The native
    // updater exists for download/set/next/reset calls made by ota.ts only.
    const plugins = (config.plugins ?? {}) as Record<string, { autoUpdate?: unknown }>;
    expect(plugins.CapacitorUpdater?.autoUpdate).toBe("off");
  });

  it("ships the generated Android config in production mode, not the dev template", () => {
    /**
     * A direct assembleRelease from this checkout reads this generated JSON.
     * The source config above is correct, but a stale or hand-edited copy here
     * would ship a debuggable WebView that accepts mixed content over http.
     * `cap sync` regenerates it; this gate catches a checkout that skipped it.
     */
    const generated = JSON.parse(
      readFileSync(resolve(ROOT, "android/app/src/main/assets/capacitor.config.json"), "utf8"),
    ) as {
      android?: { allowMixedContent?: boolean; webContentsDebuggingEnabled?: boolean };
      server?: { androidScheme?: string };
      plugins?: Record<string, { autoUpdate?: unknown }>;
    };
    expect(generated.android?.allowMixedContent).toBe(false);
    expect(generated.android?.webContentsDebuggingEnabled).toBe(false);
    expect(generated.server?.androidScheme).toBe("https");
    expect(generated.plugins?.CapacitorUpdater?.autoUpdate).toBe("off");
  });
});
