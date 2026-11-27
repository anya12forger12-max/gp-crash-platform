// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The production build obfuscates before Vite analyses imports. Any dynamic
 * specifier missing from `reservedStrings` survives into the bundle as a raw
 * runtime path (e.g. `/features/personalization/personalization-center.js`),
 * which the SPA server answers with 404 and the router shows as an error
 * screen. Pin the allowlist to the imports that actually exist in src.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const VITE_CONFIG = fileURLToPath(new URL("../vite.config.ts", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

const dynamicImports = new Set(
  sourceFiles(SRC).flatMap((file) => {
    const code = readFileSync(file, "utf8");
    return [...code.matchAll(/import\("([^"]+)"\)/g)].map((match) => match[1]);
  }),
);

const config = readFileSync(VITE_CONFIG, "utf8");
const block = config.match(/const LAZY_MODULE_SPECIFIERS = \[([\s\S]*?)\];/)?.[1] ?? "";
const reserved = new Set([...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]));

describe("production lazy imports", () => {
  it("reserves every dynamic import specifier so Vite can emit a hashed chunk", () => {
    expect([...dynamicImports].filter((specifier) => !reserved.has(specifier))).toEqual([]);
  });

  it("does not carry stale specifiers that no source imports", () => {
    expect([...reserved].filter((specifier) => !dynamicImports.has(specifier) && !specifier.startsWith("@capacitor/"))).toEqual([]);
  });
});
