import { defineConfig, type Plugin, type ServerOptions } from "vite";
import react from "@vitejs/plugin-react";
import javascriptObfuscator from "vite-plugin-javascript-obfuscator";
import { readFileSync } from "node:fs";

const gateway = process.env.VITE_API_URL ?? "http://localhost:8080";

type HostHeader = string | string[] | undefined;
type GuardRequest = { headers?: { host?: HostHeader } };
type GuardResponse = {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
};
type GuardSocket = { write(data: string): unknown; destroy(): unknown };

/**
 * Normalise a Host header to a bare lowercase hostname (IPv6 brackets and an
 * optional port removed) so comparison with the single tunnel hostname is
 * exact. Array-valued headers are not meaningful for Host, but taking the
 * first entry keeps this fail-closed rather than throwing.
 */
export function requestHostAllowed(hostHeader: HostHeader, allowedHosts?: string[]): boolean {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] ?? "" : hostHeader ?? "";
  const host = raw.trim().toLowerCase().replace(/:\d+$/, "").replace(/^\[/, "").replace(/\]$/, "");
  // Local development is always legitimate; DNS rebinding uses the attacker's
  // own hostname, which can never be one of these.
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  return Boolean(host && allowedHosts?.includes(host));
}

/**
 * This repo pins Vite 5.4.8. `server.allowedHosts` only exists from 5.4.12 /
 * 6.0.9 (GHSA-vg6x-rcgg-rjx6); on 5.4.8 the key is silently ignored, so the
 * config object alone does not stop a rebinding attack. Enforce it on the
 * actual HTTP request path.
 */
export function demoHostGuardMiddleware(allowedHosts?: string[]) {
  return (req: GuardRequest, res: GuardResponse, next: () => void): void => {
    if (requestHostAllowed(req.headers?.host, allowedHosts)) {
      next();
      return;
    }
    res.statusCode = 403;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Forbidden: unexpected Host header\n");
  };
}

/**
 * Connect middlewares never see HTTP `upgrade` requests, so the HMR and /ws
 * WebSockets need the same check on the raw server. `prependListener` puts this
 * ahead of Vite's own upgrade listeners, so a rejected socket is closed before
 * either HMR or the gateway proxy can accept it.
 */
export function demoHostGuardUpgrade(allowedHosts?: string[]) {
  return (req: GuardRequest, socket: GuardSocket): boolean => {
    if (requestHostAllowed(req.headers?.host, allowedHosts)) return false;
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return true;
  };
}

function demoHostGuardPlugin(allowedHosts?: string[]): Plugin {
  return {
    name: "gp-demo-host-guard",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(demoHostGuardMiddleware(allowedHosts));
      const httpServer = server.httpServer;
      if (httpServer) {
        const guard = demoHostGuardUpgrade(allowedHosts);
        httpServer.prependListener("upgrade", (req, socket) => {
          guard(req, socket);
        });
      }
    },
  };
}

const demoTunnelHosts = demoTunnelAllowedHosts();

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
  "../features/progression/progression-screen.js",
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

// `allowedHosts` is a Vite 6 server option. The intersection keeps this config
// type-checkable with older Vite versions used by local validation too.
const server: ServerOptions & { allowedHosts?: string[] | true } = {
  host: "0.0.0.0",
  port: 5173,
  // Demo tunnels (localhost.run, Serveo) reach the dev server through a
  // generated hostname. Allow only that exact host when explicitly opted in;
  // `true` would accept any Host header and reintroduce DNS rebinding.
  // Kept for Vite versions that implement it; the plugin below enforces the
  // same rule on the pinned 5.4.8 runtime.
  allowedHosts: demoTunnelHosts,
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
  plugins: [
    react(),
    demoHostGuardPlugin(demoTunnelHosts),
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
  server,
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
  },
  // The dependency pre-bundler defaults to Vite's `"modules"` target, which
  // esbuild 0.28 cannot lower for several combined browser targets (the dev
  // server dies with hundreds of transform errors). Pin it to the es2022
  // target the production build already uses.
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
