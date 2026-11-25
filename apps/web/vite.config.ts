import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import javascriptObfuscator from "vite-plugin-javascript-obfuscator";
import { readFileSync } from "node:fs";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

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

export default defineConfig({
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
              // Every dynamic import in src must be listed here, not just the
              // lobby one that first exposed the bug.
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
  },
  // The dependency pre-bundler defaults to Vite's `"modules"` target, which
  // esbuild 0.28 cannot lower destructuring for when several of those browser
  // targets are combined (the dev server dies with 574 transform errors).
  // Pin it to the same es2022 target the production build already uses.
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
