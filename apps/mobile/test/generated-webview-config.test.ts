import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Release gate for the WebView that actually ships.
 *
 * `apk:release` regenerates `android/app/src/main/assets/capacitor.config.json`
 * via `cap sync`. `apk:debug` deliberately regenerates it with CAP_DEV=1 (http
 * scheme, mixed content and devtools enabled). If a debug sync is the last one
 * before a release, or CAP_DEV leaks into a release shell, the signed APK ships
 * a debuggable WebView that will load plaintext subresources. This test checks
 * the generated artifact, not just the TypeScript source, so that drift is a
 * failing build rather than a shipped incident.
 */

const ROOT = resolve(import.meta.dirname, "..");
const GENERATED = resolve(
  ROOT,
  "android",
  "app",
  "src",
  "main",
  "assets",
  "capacitor.config.json",
);

interface GeneratedConfig {
  android?: { allowMixedContent?: boolean; webContentsDebuggingEnabled?: boolean };
  server?: { androidScheme?: string };
}

function readGenerated(): GeneratedConfig {
  return JSON.parse(readFileSync(GENERATED, "utf8")) as GeneratedConfig;
}

const savedCapDev = process.env.CAP_DEV;

beforeEach(() => {
  vi.resetModules();
  delete process.env.CAP_DEV;
});

afterEach(() => {
  if (savedCapDev === undefined) delete process.env.CAP_DEV;
  else process.env.CAP_DEV = savedCapDev;
});

describe("generated WebView config (release gate)", () => {
  it("ships with mixed content and WebView debugging disabled, over https", () => {
    const generated = readGenerated();
    expect(generated.android?.allowMixedContent).toBe(false);
    expect(generated.android?.webContentsDebuggingEnabled).toBe(false);
    expect(generated.server?.androidScheme).toBe("https");
  });

  it("has not drifted from the default source config", async () => {
    const { default: source } = await import("../capacitor.config.js");
    const generated = readGenerated();
    expect(generated.android?.allowMixedContent).toBe(source.android?.allowMixedContent);
    expect(generated.android?.webContentsDebuggingEnabled).toBe(
      source.android?.webContentsDebuggingEnabled,
    );
    expect(generated.server?.androidScheme).toBe(source.server?.androidScheme);
  });

  it("defaults the source config to the hardened values without CAP_DEV", async () => {
    const { default: source } = await import("../capacitor.config.js");
    expect(source.android?.allowMixedContent).toBe(false);
    expect(source.android?.webContentsDebuggingEnabled).toBe(false);
    expect(source.server?.androidScheme).toBe("https");
  });

  it("only relaxes the shell when CAP_DEV is explicitly set to 1", async () => {
    process.env.CAP_DEV = "1";
    vi.resetModules();
    const { default: devSource } = await import("../capacitor.config.js");
    expect(devSource.android?.allowMixedContent).toBe(true);
    expect(devSource.android?.webContentsDebuggingEnabled).toBe(true);
    expect(devSource.server?.androidScheme).toBe("http");
  });
});
