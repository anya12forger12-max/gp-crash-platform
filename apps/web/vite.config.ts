import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

// Backend-free demo for a static HTTPS host (GitHub Pages). It has its own
// entry point and output directory so a normal app build is never affected.
const staticDemo = process.env.GP_STATIC_DEMO === "1";
const staticInput = new URL("./static-demo.html", import.meta.url).pathname;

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
  base: staticDemo ? (process.env.GP_STATIC_BASE ?? "/gp-crash-platform/") : "/",
  // Obfuscation used to run here with `enforce: post` on every source module.
  // javascript-obfuscator rewrites dynamic import specifiers into runtime
  // variables, so Rollup could no longer split those routes: several legal
  // and social lazy chunks were silently missing from production builds.
  // Route correctness wins over source obfuscation (which is not a spec
  // requirement and is not a security boundary); see docs/DECISIONS.md.
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    // Demo tunnels (localhost.run, Serveo) reach the dev server through a
    // generated hostname. Allow it only when explicitly opted in so a normal
    // dev session keeps Vite's default host protection.
    allowedHosts: process.env.GP_DEMO_TUNNEL === "1" ? true : undefined,
    proxy: {
      // dev server talks to the api-gateway so the player app uses one origin
      "/v1": { target: gateway, changeOrigin: true },
      // Socket.IO upgrades need the same single-origin treatment behind a demo
      // HTTPS tunnel; without this the WebView cannot reach /ws.
      "/ws": { target: gateway, changeOrigin: true, ws: true },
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
  build: {
    outDir: staticDemo ? "dist-static" : "dist",
    sourcemap: false,
    target: "es2022",
    ...(staticDemo ? { rollupOptions: { input: staticInput } } : {}),
  },
});
