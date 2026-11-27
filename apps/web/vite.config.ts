import { defineConfig, type ServerOptions } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

/**
 * A demo tunnel must name exactly one concrete hostname.
 *
 * `allowedHosts: true` accepts every Host header, which turns the dev server
 * (and its /v1 and /ws proxies) into a DNS-rebinding target: an attacker page
 * can point its own hostname at the developer's loopback/LAN address and read
 * source or drive the gateway. Suffix wildcards are no better, because anyone
 * who can create a subdomain under that provider gets through. Require the
 * actual assigned host and fail closed when it is absent or malformed.
 */
export function demoTunnelAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  if (env.GP_DEMO_TUNNEL !== "1") return undefined;

  const host = (env.GP_DEMO_TUNNEL_HOST ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .toLowerCase();

  const invalid =
    host.length === 0 ||
    host.startsWith(".") ||
    host.endsWith(".") ||
    host.includes("..") ||
    host.includes(",") ||
    host.includes("*") ||
    !/^[a-z0-9.-]+$/.test(host);
  if (invalid) {
    throw new Error(
      "GP_DEMO_TUNNEL=1 requires GP_DEMO_TUNNEL_HOST to be one concrete hostname (for example abc.app.lhr.life)",
    );
  }
  return [host];
}

/**
 * The gateway trusts loopback peers and honours their forwarded-IP headers.
 * Vite proxies from loopback, so passing a client's X-Real-IP / X-Forwarded-For
 * through would let a demo client pick its own rate-limit bucket. Override
 * them; the gateway then falls back to the real peer address.
 */
export const demoTunnelProxyHeaders = {
  "x-real-ip": "",
  "x-forwarded-for": "",
} as const;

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

// `allowedHosts` is a Vite 6 server option. The intersection keeps this config
// type-checkable with older Vite versions used by local validation too.
const server: ServerOptions & { allowedHosts?: string[] | true } = {
  host: "0.0.0.0",
  port: 5173,
  // Demo tunnels (localhost.run, Serveo) reach the dev server through a
  // generated hostname. Allow only that exact host when explicitly opted in;
  // `true` would accept any Host header and reintroduce DNS rebinding.
  allowedHosts: demoTunnelAllowedHosts(),
  proxy: {
    // dev server talks to the api-gateway so the player app uses one origin.
    // Strip client-supplied forwarding headers on both routes: the gateway
    // trusts its loopback peer, so otherwise a demo client could rotate its
    // own X-Real-IP and escape the WS upgrade throttle.
    "/v1": { target: gateway, changeOrigin: true, headers: { ...demoTunnelProxyHeaders } },
    // Socket.IO upgrades need the same single-origin treatment behind a demo
    // HTTPS tunnel; without this the WebView cannot reach /ws.
    "/ws": { target: gateway, changeOrigin: true, ws: true, headers: { ...demoTunnelProxyHeaders } },
  },
};

export default defineConfig({
  // Obfuscation used to run here with `enforce: post` on every source module.
  // javascript-obfuscator rewrites dynamic import specifiers into runtime
  // variables, so Rollup could no longer split those routes: several legal
  // and social lazy chunks were silently missing from production builds.
  // Route correctness wins over source obfuscation (which is not a spec
  // requirement and is not a security boundary); see docs/DECISIONS.md.
  plugins: [react()],
  server,
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
  },
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
