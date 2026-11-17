/**
 * Guard for signed release APK builds.
 *
 * The web bundle is built into the APK, so `VITE_API_URL` is frozen at build
 * time. A release built without it has an empty API base: inside the WebView
 * every `/v1/...` request is answered by Capacitor's own asset server with
 * `index.html`, and the app fails on the first screen (the emulator showed
 * "Unexpected response ... INVALID_RESPONSE" once the client stopped hiding
 * it). There is no runtime setting to fix it after the user installs.
 *
 * Release API traffic must also be HTTPS: the release manifest keeps cleartext
 * off, so an `http://` base fails at the network layer on Android 9+.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web");

/** First `VITE_API_URL` from the environment or Vite's env files, if any. */
export function releaseApiUrl(env = process.env, webDir = WEB_DIR) {
  if (env.VITE_API_URL) return env.VITE_API_URL;
  for (const name of [".env.production.local", ".env.production", ".env"]) {
    const file = join(webDir, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = /^\s*VITE_API_URL\s*=\s*(.*?)\s*$/.exec(line);
      if (match?.[1]) return match[1].replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

/** The release API URL, or a throw that says how to provide it. */
export function assertReleaseApiUrl(env = process.env, webDir = WEB_DIR) {
  const url = releaseApiUrl(env, webDir);
  if (!url) {
    throw new Error(
      "VITE_API_URL is not set. A release APK cannot reach the API without it.\n" +
        "Set it in apps/web/.env.production (recommended) or the environment, e.g.\n" +
        "  VITE_API_URL=https://api.example.com pnpm --filter @gp/mobile apk:release",
    );
  }
  if (!url.startsWith("https://")) {
    throw new Error(
      `VITE_API_URL must use https:// for a release build (got "${url}"). ` +
        "The release manifest does not allow cleartext traffic.",
    );
  }
  return url;
}

if (process.argv[1]?.endsWith("require-release-api-url.mjs")) {
  try {
    assertReleaseApiUrl();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
