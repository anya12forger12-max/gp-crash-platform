import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Recursively list TypeScript source files below `dir`. */
export function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Every literal dynamic-import specifier in the web source.
 *
 * The obfuscator runs before Vite's import analysis. If it encodes a specifier,
 * Rollup cannot create that lazy chunk and the APK gets a runtime import of a
 * path that does not exist. Reserve all of them rather than maintaining a list
 * that silently falls behind when a route is added.
 */
export function dynamicImportSpecifiers(srcRoot: string): string[] {
  const specifiers = new Set<string>();
  for (const file of sourceFiles(srcRoot)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g)) {
      if (match[2]) specifiers.add(match[2]);
    }
  }
  return [...specifiers].sort();
}
