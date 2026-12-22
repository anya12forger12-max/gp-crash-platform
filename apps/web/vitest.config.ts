import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./test/vitest.setup.ts"],
    // jsdom gives an opaque origin ("null") by default, where localStorage and
    // sessionStorage throw SecurityError. The session-persistence and splash
    // update-gate tests exercise those APIs, so give the document a real origin.
    environmentOptions: {
      jsdom: {
        url: "http://localhost/",
      },
    },
  },
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
  },
});
