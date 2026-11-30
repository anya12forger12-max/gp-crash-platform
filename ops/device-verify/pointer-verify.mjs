import fs from "node:fs";
import WebSocket from "/home/anya/rudra/gp-audit-runtime/node_modules/.pnpm/ws@8.22.2/node_modules/ws/index.js";

const pointerUrl =
  "https://raw.githubusercontent.com/anya12forger12-max/aviator-crash/apk-release/gateway-url.txt";
const expected = fs.readFileSync("/home/anya/.gp-gateway-url.txt", "utf8").trim();

const cdpPort = process.env.GP_CDP_PORT || "9223";
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = targets.find((t) => t.type === "page" && /^https?:\/\/localhost/.test(t.url));
if (!page) throw new Error("WebViews page target not found");

const cdp = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  cdp.once("open", resolve);
  cdp.once("error", reject);
});

let nextId = 1;
const pending = new Map();
const requests = [];
let pointerRequestId = null;
let pointerBodyPromise = null;
cdp.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.method === "Network.requestWillBeSent") {
    const url = msg.params?.request?.url ?? "";
    if (url.includes("gateway-url.txt")) {
      pointerRequestId = msg.params.requestId;
      requests.push(url.split("?")[0]);
    }
    if (url.includes("trycloudflare.com")) requests.push(url.split("?")[0]);
  }
  if (
    msg.method === "Network.loadingFinished" &&
    msg.params?.requestId === pointerRequestId &&
    !pointerBodyPromise
  ) {
    pointerBodyPromise = call("Network.getResponseBody", {
      requestId: pointerRequestId,
    }).catch(() => null);
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
});

function call(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    cdp.send(JSON.stringify({ id, method, params }));
  });
}

await call("Network.enable");
await call("Page.enable");
await call("Page.reload", { ignoreCache: true });
await new Promise((resolve) => setTimeout(resolve, 6000));

let bootPointerValue = null;
if (pointerBodyPromise) {
  const body = await Promise.race([
    pointerBodyPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);
  bootPointerValue = body?.body?.trim() ?? null;
}

const fresh = await call("Runtime.evaluate", {
  expression: `fetch(${JSON.stringify(pointerUrl)}, {cache: "no-store"}).then(async r => ({status: r.status, text: (await r.text()).trim()}))`,
  awaitPromise: true,
  returnByValue: true,
});
if (fresh.exceptionDetails) throw new Error("fresh pointer fetch failed in WebView");

const result = {
  page: page.url,
  bootRequestedPointer: requests.some((r) => r.endsWith("/gateway-url.txt")),
  bootPointerValue,
  freshWebViewPointer: fresh.result.value,
  expected,
  matches: fresh.result.value?.status === 200 && fresh.result.value?.text === expected && bootPointerValue === expected,
};
console.log(JSON.stringify(result, null, 2));
cdp.close();
// A printed `matches: false` used to leave the shell wrapper with exit 0, so a
// stale pointer in the WebView still counted as a successful device check.
if (!result.bootRequestedPointer || !result.matches) process.exit(1);
