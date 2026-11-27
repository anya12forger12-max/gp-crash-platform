import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The obfuscator runs before Vite's import analysis. If it encodes a dynamic
 * import specifier, the APK asks for a URL that does not exist at runtime.
 * Vite config keeps a reserved-string allowlist for exactly these specifiers;
 * this guard makes sure a new lazy route cannot silently escape it.
 */
const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = join(WEB_ROOT, "src");
const VITE_CONFIG = readFileSync(join(WEB_ROOT, "vite.config.ts"), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function stringLiterals(block: string): string[] {
  return [...block.matchAll(/(['"])([^'"\n]+)\1/g)].map((match) => match[2] ?? "");
}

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

const allowlistBlock = VITE_CONFIG.match(
  /const LAZY_MODULE_SPECIFIERS\s*=\s*\[([\s\S]*?)\];/,
)?.[1] ?? "";
const allowlist = new Set(stringLiterals(allowlistBlock));

const reservedBlock = VITE_CONFIG.match(/reservedStrings:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
const reservedLiterals = new Set(stringLiterals(reservedBlock));
const usesAllowlist = /\.\.\.\s*LAZY_MODULE_SPECIFIERS/.test(reservedBlock);

describe("web dynamic-import allowlist", () => {
  it("scans real source files and finds the lazy routes", () => {
    expect(sourceFiles(SRC_ROOT).length).toBeGreaterThan(0);
    expect(importCalls.length).toBeGreaterThan(0);
  });

  it("only uses literal dynamic import specifiers that can be reserved", () => {
    expect(importCalls.filter((call) => call.specifier === null)).toEqual([]);
  });

  it("reserves every dynamic import specifier in src", () => {
    const missingFromAllowlist = importCalls
      .filter((call) => call.specifier !== null && !allowlist.has(call.specifier))
      .map((call) => `${call.file}: ${call.specifier}`);
    expect(missingFromAllowlist).toEqual([]);

    const missingFromObfuscator = importCalls
      .filter((call) => call.specifier !== null && !usesAllowlist && !reservedLiterals.has(call.specifier))
      .map((call) => `${call.file}: ${call.specifier}`);
    expect(missingFromObfuscator).toEqual([]);
  });

  it("keeps the native lobby specifier and wires the allowlist into reservedStrings", () => {
    expect(allowlist.has("../lobby/home-screen.js")).toBe(true);
    expect(usesAllowlist).toBe(true);
  });
});
