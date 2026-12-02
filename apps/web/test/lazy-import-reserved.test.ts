import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { dynamicImportSpecifiers, sourceFiles } from "../scripts/dynamic-import-specifiers.js";

/**
 * The obfuscator runs before Vite's import analysis. A literal dynamic import
 * that is not reserved is encoded into a runtime variable, Rollup can no longer
 * split the route, and the APK silently loses that screen. The build's
 * assert-lazy-chunks.mjs catches the emitted-chunk symptom; this test catches
 * the source pattern before a missing reservation can reach a build.
 */
const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = join(WEB_ROOT, "src");
const VITE_CONFIG = readFileSync(join(WEB_ROOT, "vite.config.ts"), "utf8");

function literalSpecifier(expression: string): string | null {
  return expression.trim().match(/^(['"])([^'"\n]+)\1$/)?.[2] ?? null;
}

const importCalls = sourceFiles(SRC_ROOT).flatMap((file) => {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(/\bimport\s*\(([^)]*)\)/g)].map((match) => ({
    file: relative(WEB_ROOT, file),
    expression: match[1] ?? "",
    specifier: literalSpecifier(match[1] ?? ""),
  }));
});

describe("obfuscator dynamic-import reservations", () => {
  it("finds the lazy routes instead of passing an empty scan", () => {
    expect(sourceFiles(SRC_ROOT).length).toBeGreaterThan(0);
    expect(importCalls.length).toBeGreaterThan(0);
  });

  it("keeps every dynamic import a literal specifier", () => {
    expect(importCalls.filter((call) => call.specifier === null)).toEqual([]);
  });

  it("reserves every literal dynamic import", () => {
    const reserved = new Set(dynamicImportSpecifiers(SRC_ROOT));
    const missing = importCalls
      .filter((call) => call.specifier !== null && !reserved.has(call.specifier))
      .map((call) => `${call.file}: ${call.specifier}`);
    expect(missing).toEqual([]);
  });

  it("wires the derived reservations into the build-only plugin", () => {
    expect(VITE_CONFIG).toMatch(/reservedStrings:\s*dynamicImportSpecifiers\(SRC_ROOT\)/);
  });

  it("includes the legal and social route chunk specifiers", () => {
    const reserved = new Set(dynamicImportSpecifiers(SRC_ROOT));
    for (const specifier of [
      "../features/legal/terms-of-service-screen.js",
      "../features/legal/privacy-policy-screen.js",
      "../features/social/social-hub-screen.js",
      "../features/social/rooms-screen.js",
    ]) {
      expect(reserved.has(specifier)).toBe(true);
    }
  });
});
