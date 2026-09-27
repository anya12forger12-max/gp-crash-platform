import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Phase 7 of OPENCODE_MASTER_APK_PROMPT.md — Capacitor 6 Android shell.
 * webDir points at the built SPA so the APK ships the real bundle.
 */
const config: CapacitorConfig = {
  appId: "com.gp.crash",
  appName: "GP Crash",
  webDir: "../web/dist",
  android: {
    allowMixedContent: false,
    // capture the JS-side back button + hardware back routing
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: "https",
  },
  plugins: {
    CapacitorHttp: { enabled: false },
  },
};

export default config;
