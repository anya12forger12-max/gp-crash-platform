import type { CapacitorConfig } from "@capacitor/cli";

const dev = process.env.CAP_DEV === "1";

const config: CapacitorConfig = {
  appId: "com.gp.crash",
  appName: "Aviator",
  webDir: "dist",
  android: {
    allowMixedContent: dev,
    webContentsDebuggingEnabled: dev,
  },
  server: {
    androidScheme: dev ? "http" : "https",
  },
  plugins: {
    CapacitorHttp: { enabled: false },
  },
};

export default config;
