import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import javascriptObfuscator from "vite-plugin-javascript-obfuscator";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const gatewayDefault = process.env.VITE_API_URL ?? "http://localhost:8080";

// Every dynamic import specifier in apps/web/src. See reservedStrings below.
const LAZY_MODULE_SPECIFIERS = [
  // Native bridge dynamic plugins. The obfuscator runs before Vite import
  // analysis; encoding one of these bare specifiers leaves a runtime
  // `import("@capacitor/preferences")` in the bundle, which Capacitor's
  // WebView cannot resolve. Reserving them keeps the specifier literal so Vite
  // can rewrite and bundle the plugin.
  "@capacitor/app",
  "@capacitor/browser",
  "@capacitor/clipboard",
  "@capacitor/device",
  "@capacitor/haptics",
  "@capacitor/keyboard",
  "@capacitor/network",
  "@capacitor/preferences",
  "@capacitor/share",
  "@capacitor/status-bar",
  "@capacitor/toast",
  "../lobby/home-screen.js",
  "../features/blackjack/blackjack-screen.js",
  "../features/fairness/fairness-screen.js",
  "../features/history/history-screen.js",
  "../features/leaderboard/leaderboard-screen.js",
  "../features/legal/age-verification-policy-screen.js",
  "../features/legal/intellectual-property-screen.js",
  "../features/legal/legal-disclaimer-screen.js",
  "../features/legal/privacy-policy-screen.js",
  "../features/legal/terms-of-service-screen.js",
  "../features/notifications/notifications-screen.js",
  "../features/poker/poker-screen.js",
  "../features/profile/profile-screen.js",
  "../features/referral/referral-screen.js",
  "../features/responsible-gaming/responsible-gaming-screen.js",
  "../features/roulette/roulette-screen.js",
  "../features/settings/settings-screen.js",
  "../features/slot/slot-screen.js",
  "../features/support/support-screen.js",
  "../features/vip/vip-screen.js",
  "../features/wallet/payments-screens.js",
  "../features/wallet/wallet-screen.js",
];

/**
 * CSP hash of the pre-paint theme bootstrap.
 *
 * The inline script has to run before first paint, so we cannot move it to an
 * external file without reintroducing the light-theme flash. Hashing its exact
 * bytes lets the production CSP allow that one script and nothing else inline:
 * an injected `<script>` has different bytes, so it is blocked. The hash is
 * derived from index.html at config time, so editing the script cannot leave a
 * stale allow-list entry behind.
 */
function themeBootstrapHash(): string {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const match = html.match(/<script id="theme-bootstrap">([\s\S]*?)<\/script>/);
  const script = match?.[1];
  if (!script) throw new Error('index.html is missing <script id="theme-bootstrap">');
  return `'sha256-${createHash("sha256").update(script, "utf8").digest("base64")}'`;
}

/** Only literal origins go into connect-src; a bare path or wildcard would weaken it. */
function literalOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The meta CSP lives in index.html so it also applies when the SPA is served as
 * a static bundle (the APK's local assets and plain static hosts set no headers).
 * `frame-ancestors` is ignored in a meta tag, so the hosting layer must still
 * send `frame-ancestors 'none'` + `nosniff` headers; see docs/DECISIONS.md.
 */
function contentSecurityPolicy(production: boolean, env: Record<string, string>): string {
  if (!production) {
    // Dev needs Vite's injected HMR / React Refresh inline scripts and eval.
    // This string is never used by `vite build`.
    return [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: http: https:",
      "font-src 'self' data:",
      "connect-src 'self' http: https: ws: wss:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
    ].join("; ");
  }

  const connect = [
    "'self'",
    literalOrigin(env.VITE_API_URL),
    literalOrigin(env.VITE_WS_URL),
    // Signed OTA bundles are fetched at runtime from the CDN named in the
    // notice; pin its origin at build time rather than allowing all of https:.
    env.VITE_OTA_CDN_ORIGIN?.trim() || null,
  ].filter((value): value is string => Boolean(value));

  return [
    "default-src 'self'",
    `script-src 'self' ${themeBootstrapHash()}`,
    // React sets inline `style` attributes; no user HTML is rendered anywhere.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "form-action 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

// The version this client reports to the OTA service, taken from package.json.
//
// It was the string "1.0.0" written into the splash screen, while package.json
// said 0.1.0. That matters because the OTA service decides what to offer with
// `compareVersions(bundle.version, client.current) > 0`: a client claiming 1.0.0 is
// offered every bundle built since 1.0.0 forever, and a client genuinely on 0.9.0
// would never be told about a bundle it needs. Reading it from the manifest means
// bumping the version and reporting it are the same act, and cannot drift apart.
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig(({ command, mode }) => {
  const production = command === "build" && mode === "production";
  // `.env.production` values are NOT copied into process.env by Vite. Load them
  // explicitly or the CSP ends up with `connect-src 'self'` and a release APK
  // whose WebView cannot reach the API it was built against.
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const gateway = env.VITE_API_URL ?? gatewayDefault;
  return {
    plugins: [
      react(),
      ...(process.env.VITEST !== "true"
        ? [
            javascriptObfuscator({
              apply: "build",
              options: {
                compact: true,
                controlFlowFlattening: false,
                deadCodeInjection: false,
                debugProtection: false,
                disableConsoleOutput: true,
                identifierNamesGenerator: "hexadecimal",
                log: false,
                renameGlobals: false,
                // Keep module specifiers intact: the post transform runs before
                // Vite import analysis, so encoding a lazy import path turns it into
                // a runtime fetch of a non-existent /features/*.js URL in the APK.
                reservedStrings: [...LAZY_MODULE_SPECIFIERS],
                rotateStringArray: true,
                selfDefending: false,
                splitStrings: false,
                stringArray: true,
                stringArrayEncoding: ["base64"],
                stringArrayThreshold: 0.75,
              },
            }),
          ]
        : []),
    ],
    server: {
      host: "0.0.0.0",
      port: 5173,
      proxy: {
        // dev server talks to the api-gateway so the player app uses one origin
        "/v1": { target: gateway, changeOrigin: true },
      },
    },
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
      // %VITE_APP_CSP% in index.html is replaced from this define. Building a
      // strict policy only for production keeps the dev-server HMR working.
      "import.meta.env.VITE_APP_CSP": JSON.stringify(contentSecurityPolicy(production, env)),
    },
    build: { outDir: "dist", sourcemap: false, target: "es2022" },
  };
});
