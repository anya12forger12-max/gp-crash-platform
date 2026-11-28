import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Phase 7 of OPENCODE_MASTER_APK_PROMPT.md — Capacitor 6 Android shell.
 * webDir points at the built SPA so the APK ships the real bundle.
 *
 * `CAP_DEV=1` is for local device/emulator testing only. The emulator reaches the
 * host at `http://10.0.2.2:8080`, and a page served from `https://localhost`
 * cannot request an `http://` API — the WebView blocks it as mixed content, which
 * is how the first emulator run failed with `Mixed Content: ... has been blocked`.
 * Dev builds therefore serve the WebView over `http` and permit mixed content;
 * release builds keep `https` and mixed content off, which
 * `scripts/predeploy` + the APK manifest check assert.
 */
const dev = process.env.CAP_DEV === "1";

const config: CapacitorConfig = {
  appId: "com.gp.crash",
  appName: "Aviator",
  webDir: "../web/dist",
  android: {
    allowMixedContent: dev,
    // capture the JS-side back button + hardware back routing
    webContentsDebuggingEnabled: dev,
  },
  server: {
    androidScheme: dev ? "http" : "https",
  },
  plugins: {
    CapacitorHttp: { enabled: false },
    // Self-hosted OTA is explicit: the SPA verifies bytes and calls set/next
    // itself. Capgo's automatic updater must never install unverified bundles.
    CapacitorUpdater: { autoUpdate: "off", appReadyTimeout: 10000 },
  },
};

export default config;
