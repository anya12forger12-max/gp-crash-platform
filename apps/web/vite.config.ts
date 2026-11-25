import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import javascriptObfuscator from "vite-plugin-javascript-obfuscator";
import { readFileSync } from "node:fs";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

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
              // a runtime fetch of a non-existent /lobby/*.js URL in the APK.
              reservedStrings: ["../lobby/home-screen.js"],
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
  // Import the luxury casino design tokens so the dev server pre-bundler knows
  // about them and doesn't trigger 574 transform errors (same root cause as
  // the optimizeDeps pin). The actual CSS is applied at runtime via the index.html
  // data-theme attribute added by the Vite index template.
  // @see packages/ui/src/tokens.css
  // No runtime import needed — tokens are injected via the index.html data-theme.
  // @TODO: When Vite's dependency pre-bundler supports CSS custom properties,
  // uncomment the line below.
  // import '@gp/ui/tokens.css';
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
