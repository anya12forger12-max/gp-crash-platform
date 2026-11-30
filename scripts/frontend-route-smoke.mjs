#!/usr/bin/env node
/**
 * Browser smoke check for every player route, at every supported viewport.
 *
 * Component tests prove what a screen renders with a hand-built store; they
 * cannot see a wrong body width, a control without an accessible name, or an
 * uncaught error after a lazy chunk arrives. This harness drives the real
 * production bundle in headless Chromium over the DevTools protocol, with the
 * API answered by deterministic fixtures so no live data or credentials are
 * needed. It is deliberately dependency-free: Node's WebSocket and Chromium
 * are the only requirements.
 *
 * Usage:
 *   pnpm --filter @gp/web build
 *   pnpm --filter @gp/web preview -- --host 127.0.0.1 --port 4173
 *   node scripts/frontend-route-smoke.mjs [--url http://127.0.0.1:4173] \
 *     [--viewports 3840x2160,2560x1440,1920x1080,1440x900,1024x768,768x1024,390x844,360x800]
 *
 * Exits non-zero if any route has an uncaught error, a failed resource, a
 * blank/stuck screen, document-level horizontal overflow, or an unlabelled
 * interactive control. Artifacts are written under /tmp/gp-frontend-smoke by
 * default; set SMOKE_ARTIFACTS to change the directory.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const BASE_URL = arg("--url", process.env.SMOKE_URL ?? "http://127.0.0.1:4173").replace(/\/$/, "");
const ARTIFACTS = process.env.SMOKE_ARTIFACTS ?? join(tmpdir(), "gp-frontend-smoke");
const VIEWPORTS = arg(
  "--viewports",
  "3840x2160,2560x1440,1920x1080,1440x900,1024x768,768x1024,390x844,360x800",
)
  .split(",")
  .map((v) => {
    const [width, height] = v.split("x").map(Number);
    if (!width || !height) throw new Error(`bad viewport: ${v}`);
    return { width, height };
  });

const PUBLIC_ROUTES = [
  "/", "/login", "/register", "/forgot", "/support",
  "/legal/terms", "/legal/privacy", "/legal/disclaimer",
  "/legal/intellectual-property", "/legal/age-verification", "/legal/refunds",
];

const AUTH_ROUTES = [
  "/command", "/discover", "/favorites", "/personalization", "/crash",
  "/roulette", "/games/roulette", "/blackjack", "/games/blackjack",
  "/poker", "/games/poker", "/slot", "/games/slot", "/notifications",
  "/wallet", "/wallet/deposit/crypto", "/wallet/deposit/fiat", "/wallet/withdraw",
  "/history", "/profile", "/settings", "/fairness", "/responsible-gaming",
  "/vip", "/referral", "/leaderboard", "/progression", "/rewards",
  "/promotions", "/payments/smoke", "/history/smoke", "/fairness/verify/smoke",
];

/** Empty but shape-correct answers. Screens must render honest empty states. */
const apiFixture = (pathname) => {
  const user = { id: "u-smoke", username: "smoke", email: "smoke@example.test", role: "player" };
  const items = [];
  switch (pathname) {
    case "/v1/auth/me":
      return { user };
    case "/v1/app/version":
      return { version: "0.0.0", updateAvailable: false, mandatory: false, nativeUpdateRequired: false };
    case "/v1/user/profile":
      return { profile: { ...user, firstName: "", lastName: "", phone: "", country: "", avatar: "" } };
    case "/v1/wallet/balance":
      return { balance: "0", bonus: "0", escrow: "0", currency: "USD" };
    case "/v1/wallet/transactions":
      return { items, nextCursor: null };
    case "/v1/referral/code":
      return { code: "SMOKE", link: `${BASE_URL}/register?ref=SMOKE`, deepLink: "app://r/SMOKE" };
    case "/v1/games":
      return {
        items: ["crash", "roulette", "blackjack", "poker", "slot"].map((code) => ({
          code, name: code, enabled: true,
        })),
      };
    case "/v1/vip/status":
      return { tier: "Bronze", wager: "0", nextTier: "Silver", rakebackPercent: "0" };
    case "/v1/vip/tiers":
      return { items };
    case "/v1/games/crash/current":
      return { state: { phase: "idle", roundId: "smoke", multiplier: 1, startedAt: 0 } };
    case "/v1/games/poker/table":
      return { table: { id: "smoke", seats: [], phase: "idle" } };
    case "/v1/player/limits":
      return { limits: {}, state: {} };
    case "/v1/player/exclusions":
      return { items };
    case "/v1/player/attestation":
      return { attestation: { status: "none" } };
    default:
      return {
        items, data: [], rows: [], topWins: [], state: {}, status: {}, profile: {},
        limits: {}, attestation: { status: "none" }, ok: true, claimed: false,
        nextCursor: null, balance: "0", currency: "USD",
      };
  }
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(`${message.error.message}: ${JSON.stringify(message.error.data ?? "")}`));
        else entry.resolve(message.result);
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function launchChromium() {
  const profile = mkdtempSync(join(tmpdir(), "gp-smoke-chrome-"));
  const chrome = process.env.CHROME_PATH ?? "/usr/bin/chromium";
  const child = spawn(chrome, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--disable-background-networking", "about:blank",
  ], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  let port = 0;
  for (let i = 0; i < 100; i += 1) {
    if (existsSync(portFile)) {
      port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
      if (port) break;
    }
    await delay(100);
  }
  if (!port) {
    child.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true });
    throw new Error(`Chromium did not open a debug port (${chrome})`);
  }
  return { child, profile, port };
}

async function connect(port) {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === "page");
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", reject, { once: true });
        });
        return new CDP(ws);
      }
    } catch {
      /* browser still starting */
    }
    await delay(100);
  }
  throw new Error("no page target");
}

const pageProbe = `(() => {
  const root = document.getElementById("root");
  const text = (root?.innerText ?? "").trim();
  const vw = window.innerWidth;
  const labelled = (el) => {
    if (el.getAttribute("aria-label") || el.getAttribute("title")) return true;
    if (el.getAttribute("aria-labelledby")) return true;
    if ((el.textContent ?? "").trim()) return true;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
      if (el.getAttribute("placeholder")) return true;
      if (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) return true;
      if (el.closest("label")) return true;
    }
    return false;
  };
  const inScrollableX = (el) => {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if ((s.overflowX === "auto" || s.overflowX === "scroll") && n.scrollWidth > n.clientWidth + 1) return true;
    }
    return false;
  };
  const badControls = [...document.querySelectorAll("button,a[href],[role=button],input,select,textarea")]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      if (el.closest("[aria-hidden=true]")) return false;
      return !labelled(el);
    })
    .slice(0, 10)
    .map((el) => el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(" ").slice(0, 2).join(".") : ""));
  const badImages = [...document.querySelectorAll("img")]
    .filter((img) => !img.hasAttribute("alt") && !img.closest("[aria-hidden=true]"))
    .slice(0, 10)
    .map((img) => String(img.getAttribute("src")).slice(0, 120));
  const overflow = [...document.querySelectorAll("body *")]
    .filter((el) => {
      if (el.closest("[aria-hidden=true]")) return false;
      if (inScrollableX(el)) return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > vw + 2 || r.left < -2);
    })
    .slice(0, 10)
    .map((el) => el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(" ").slice(0, 2).join(".") : ""));
  const splashOverlay = document.querySelector('[data-testid="update-gate"], [data-testid="splash-screen"]');
  const splashCopy = /Checking for updates|NEO·2077|CASINO OPERATING ENVIRONMENT|SKIP INTRO/i.test(text);
  const hasAppShell = Boolean(document.querySelector('main, [data-testid="app-shell"], nav a[href="/crash"]'));
  return {
    path: location.pathname,
    title: document.title,
    rootChildren: root?.children.length ?? 0,
    textLength: text.length,
    firstText: text.slice(0, 160),
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: vw,
    splashStuck: Boolean(splashOverlay) || (splashCopy && !hasAppShell),
    badControls,
    badImages,
    overflow,
  };
})()`;

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });
  const browser = await launchChromium();
  let cdp;
  try {
    cdp = await connect(browser.port);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });

    let events = [];
    cdp.on((message) => {
      if (message.method === "Fetch.requestPaused") {
        const { requestId, request } = message.params;
        let url;
        try {
          url = new URL(request.url);
        } catch {
          void cdp.send("Fetch.continueRequest", { requestId });
          return;
        }
        if (url.origin === new URL(BASE_URL).origin && url.pathname.startsWith("/v1/")) {
          const body = Buffer.from(JSON.stringify({
            request_id: "smoke", success: true, data: apiFixture(url.pathname),
          })).toString("base64");
          void cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: "content-type", value: "application/json" }],
            body,
          });
        } else {
          void cdp.send("Fetch.continueRequest", { requestId });
        }
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        events.push({ kind: "exception", text: message.params.exceptionDetails.text });
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        events.push({
          kind: "console",
          text: message.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300),
        });
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        const text = message.params.entry.text;
        // No backend is running in this harness. A rejected realtime socket is
        // an environmental absence, not a frontend defect; the client already
        // reports it in its own connection state.
        if (!/WebSocket connection to|wss?:\/\//.test(text)) {
          events.push({ kind: "log", text: text.slice(0, 300) });
        }
      }
      if (message.method === "Network.loadingFailed") {
        const text = message.params.errorText ?? "failed";
        // Lazy chunks are aborted by navigation; those are not resource failures.
        if (!/ERR_ABORTED/.test(text)) events.push({ kind: "network", text });
      }
    });

    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `try {
        const guest = ["/login", "/register", "/forgot"].includes(location.pathname);
        if (guest) localStorage.removeItem("gp.auth");
        else localStorage.setItem("gp.auth", ${JSON.stringify(JSON.stringify({ accessToken: "smoke", refreshToken: "smoke" }))});
      } catch {}`,
    });

    const results = [];
    for (const viewport of VIEWPORTS) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.width < 500,
      });
      for (const route of [...PUBLIC_ROUTES, ...AUTH_ROUTES]) {
        events = [];
        await cdp.send("Page.navigate", { url: BASE_URL + route });
        let probe = {};
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await delay(attempt === 0 ? 600 : 400);
          const evaluated = await cdp.send("Runtime.evaluate", {
            expression: pageProbe,
            awaitPromise: true,
            returnByValue: true,
          });
          probe = evaluated.result.value ?? {};
          const ready = !probe.splashStuck && probe.rootChildren > 0 && probe.textLength >= 20;
          if (ready) break;
        }
        const problems = [];
        if (probe.rootChildren === 0 || probe.textLength < 20) problems.push("blank screen");
        if (probe.splashStuck) problems.push("stuck on splash");
        if (probe.path !== route) problems.push(`redirected to ${probe.path}`);
        if (probe.scrollWidth > probe.innerWidth + 1) {
          problems.push(`horizontal overflow ${probe.scrollWidth} > ${probe.innerWidth}`);
        }
        if (probe.badControls?.length) problems.push(`unlabelled controls: ${probe.badControls.join(", ")}`);
        if (probe.badImages?.length) problems.push(`images without alt: ${probe.badImages.join(", ")}`);
        if (probe.overflow?.length) problems.push(`overflowing elements: ${probe.overflow.join(", ")}`);
        for (const event of events) problems.push(`${event.kind}: ${event.text}`);
        results.push({ viewport: `${viewport.width}x${viewport.height}`, route, problems, probe });
        const label = problems.length ? "FAIL" : "ok  ";
        console.log(`${label} ${viewport.width}x${viewport.height} ${route}${problems.length ? " :: " + problems.join(" | ") : ""}`);
      }
    }

    const failures = results.filter((r) => r.problems.length);
    const report = {
      baseUrl: BASE_URL,
      routes: [...PUBLIC_ROUTES, ...AUTH_ROUTES].length,
      viewports: VIEWPORTS.map((v) => `${v.width}x${v.height}`),
      checks: results.length,
      failures: failures.length,
      results,
    };
    writeFileSync(join(ARTIFACTS, "results.json"), JSON.stringify(report, null, 2));
    console.log(`\n${results.length - failures.length}/${results.length} checks passed; artifacts in ${ARTIFACTS}`);
    process.exitCode = failures.length ? 1 : 0;
  } finally {
    cdp?.ws.close();
    browser.child.kill("SIGTERM");
    try {
      rmSync(browser.profile, { recursive: true, force: true });
    } catch {
      // Chromium can still be releasing files as we exit; the OS temp cleaner
      // will remove the profile, and a cleanup race must not fail the audit.
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
