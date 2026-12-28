import { defineConfig, type Plugin, type ServerOptions } from "vite";
import react from "@vitejs/plugin-react";
import javascriptObfuscator from "vite-plugin-javascript-obfuscator";
import { readFileSync, writeFileSync } from "node:fs";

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
 * WebSockets need the same check on the raw server.
 */
export function demoHostGuardUpgrade(allowedHosts?: string[]) {
  return (req: GuardRequest, socket: GuardSocket): boolean => {
    if (requestHostAllowed(req.headers?.host, allowedHosts)) return false;
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return true;
  };
}

export interface UpgradeServer {
  emit(event: string, ...args: unknown[]): boolean;
}

/**
 * EventEmitter invokes every `upgrade` listener even when one of them destroys
 * the socket. `prependListener` therefore only sent the client a 403: Vite's
 * HMR and /ws proxy listeners still ran and forwarded the attacker's headers
 * upstream. Vite registers its proxy listener after `configureServer`, so
 * capturing existing listeners is not enough either. Intercept `emit` itself:
 * a rejected Host never reaches any upgrade listener, including ones added
 * later.
 */
export function installDemoHostUpgradeGuard(server: UpgradeServer, allowedHosts?: string[]): void {
  const guard = demoHostGuardUpgrade(allowedHosts);
  const originalEmit = server.emit;
  server.emit = function (this: UpgradeServer, event, ...args) {
    if (event === "upgrade") {
      const [req, socket] = args as [GuardRequest, GuardSocket];
      if (guard(req, socket)) return false;
    }
    return originalEmit.call(this, event, ...args);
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
        installDemoHostUpgradeGuard(httpServer as unknown as UpgradeServer, allowedHosts);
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
  "../features/crash/crash-screen.js",
  "../lobby/home-screen.js",
  "../features/command/command-center-screen.js",
  "../features/dashboard/dashboard-screen.js",
  "../features/discover/discover-screen.js",
  "../features/rewards/rewards-screen.js",
  "../features/promotions/promotions-screen.js",
  "../features/blackjack/blackjack-screen.js",
  "../features/fairness/fairness-screen.js",
  "../features/history/history-screen.js",
  "../features/leaderboard/leaderboard-screen.js",
  "../features/legal/age-verification-policy-screen.js",
  "../features/legal/intellectual-property-screen.js",
  "../features/legal/legal-disclaimer-screen.js",
  "../features/legal/privacy-policy-screen.js",
  "../features/legal/refund-cancellation-screen.js",
  "../features/legal/terms-of-service-screen.js",
  "../features/notifications/notifications-screen.js",
  "../features/personalization/personalization-center.js",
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

/**
 * The generated stylesheet is render-blocking: under simulated throttling it
 * delayed the pre-painted hero by ~1.5 s. Load it non-blocking at build time,
 * after the inline hero CSS has already allowed first paint. The same stylesheet
 * still reaches every route, and dev keeps Vite's normal style HMR.
 */
function deferBuildCss(): Plugin {
  return {
    name: "defer-build-css",
    apply: "build",
    closeBundle() {
      const outDir = new URL("./dist/", import.meta.url);
      const htmlPath = new URL("index.html", outDir);
      const html = readFileSync(htmlPath, "utf8");
      const link = html.match(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/);
      const href = link?.[1];
      if (!link || !href) return;
      const deferred = `<link rel="preload" as="style" href="${href}" onload="this.onload=null;this.rel='stylesheet'"><noscript><link rel="stylesheet" href="${href}"></noscript>`;
      writeFileSync(htmlPath, html.replace(link[0], deferred));
    },
  };
}

/**
 * Defer evaluation of the app entry only on the anonymous public landing,
 * where the pre-painted hero already owns the first frame. Two animation
 * frames plus a short timeout let the browser decode and paint that hero (and
 * register it as LCP) before the React runtime competes for the main thread.
 * Other routes load the entry as soon as the document is parsed. Modulepreloads
 * are removed because fetching the runtime before the hero would restate the
 * same discovery delay under simulated throttling.
 */
function deferEntryScript(): Plugin {
  return {
    name: "defer-entry-script",
    apply: "build",
    closeBundle() {
      const outDir = new URL("./dist/", import.meta.url);
      const htmlPath = new URL("index.html", outDir);
      const html = readFileSync(htmlPath, "utf8");
      const script = html.match(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/);
      const src = script?.[1];
      if (!script || !src) return;
      // The fallback timer matters: `load` never fires if any resource hangs,
      // and the app would then never boot on the landing page. It also covers a
      // hidden WebView, where requestAnimationFrame is paused until visible.
      const loader = `<script>(function(){var s=document.createElement("script");s.type="module";s.src="${src}";var started=false;function load(){if(started)return;started=true;document.body.appendChild(s)}function afterPaint(){requestAnimationFrame(function(){requestAnimationFrame(function(){setTimeout(load,50)})})}var hero=false;try{hero=location.pathname==="/"&&!localStorage.getItem("gp.auth")}catch(e){}if(hero&&document.readyState!=="complete"){window.addEventListener("load",afterPaint,{once:true});setTimeout(load,3000)}else if(hero)afterPaint();else if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",load,{once:true});else load()})()</script>`;
      // Modulepreloads would fetch the deferred runtime before the hero image,
      // recreating the original discovery delay under simulated throttling.
      const withoutPreloads = html.replace(/<link rel="modulepreload"[^>]*>/g, "");
      writeFileSync(htmlPath, withoutPreloads.replace(script[0], loader));
    },
  };
}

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
    deferBuildCss(),
    deferEntryScript(),
  ],
  server,
  // The workspace pins esbuild >=0.25 for security. That version no longer
  // lowers destructuring for Vite's old default dev target, so dev and build
  // must agree on the modern target the WebView actually ships.
  esbuild: { target: "es2022" },
  // The dependency pre-bundler defaults to Vite's `"modules"` target, which
  // esbuild 0.28 cannot lower for several combined browser targets (the dev
  // server dies with hundreds of transform errors). Pin it to the es2022
  // target the production build already uses.
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        // Split vendored runtime out of the app entry. This keeps each emitted
        // chunk below Vite's 500 kB warning without lazy-loading shared runtime
        // that every route needs.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/react-router|@remix-run/.test(id)) return "router";
          if (/react-dom|[\\/]react[\\/]|scheduler/.test(id)) return "react";
          if (/@reduxjs\/toolkit|react-redux|[\\/]redux[\\/]|[\\/]immer[\\/]|[\\/]reselect[\\/]|use-sync-external-store/.test(id)) return "state";
          if (/framer-motion|motion-dom|motion-utils/.test(id)) return "motion";
          if (/socket\.io|engine\.io/.test(id)) return "realtime";
          if (/@capacitor/.test(id)) return "capacitor";
          if (/lucide-react/.test(id)) return "icons";
          return undefined;
        },
      },
    },
  },
});
