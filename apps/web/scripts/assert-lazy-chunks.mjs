import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * Build gate for 06_FRONTEND.md:121 -- every non-shell route is lazy.
 *
 * A source transformer must never be allowed to rewrite the dynamic import
 * specifiers: when that happened Vite emitted a single bundle and the legal
 * and social routes disappeared as separate chunks. Assert the emitted files,
 * not the source, so the failure appears at build time instead of in a phone
 * whose router silently cannot load a screen.
 */
const here = dirname(fileURLToPath(import.meta.url));
const assetsDir = resolve(here, "../dist/assets");
let files;
try {
  files = readdirSync(assetsDir);
} catch {
  globalThis.console.error(`[lazy-chunks] missing ${assetsDir}; run vite build first`);
  globalThis.process.exit(1);
}

const chunks = files.filter((f) => f.endsWith(".js"));
const has = (pattern) => chunks.some((f) => pattern.test(f));
const required = [
  [/^terms-of-service-screen-.*\.js$/, "legal: terms-of-service-screen"],
  [/^privacy-policy-screen-.*\.js$/, "legal: privacy-policy-screen"],
  [/^social-hub-screen-.*\.js$/, "social: social-hub-screen"],
  [/^rooms-screen-.*\.js$/, "social: rooms-screen"],
];
const missing = required.filter(([pattern]) => !has(pattern)).map(([, name]) => name);
if (missing.length > 0) {
  globalThis.console.error(`[lazy-chunks] missing lazy route chunks: ${missing.join(", ")}`);
  globalThis.console.error(`[lazy-chunks] emitted chunks: ${chunks.join(", ")}`);
  globalThis.process.exit(1);
}
globalThis.console.log(`[lazy-chunks] ${chunks.length} chunks; legal + social lazy routes present`);
