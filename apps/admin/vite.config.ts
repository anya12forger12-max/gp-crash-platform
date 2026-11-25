import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5174,
    proxy: {
      "/v1": { target: gateway, changeOrigin: true },
    },
  },
  // Keep dev dependency pre-bundling on the same target as the production
  // build; Vite's default multi-browser target breaks with esbuild 0.28.
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  // @see packages/ui/src/tokens.css
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
