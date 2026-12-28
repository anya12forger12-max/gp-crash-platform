// Real-browser smoke test: loads the app in headless Chrome, accepts the
// terms/consent gates, waits for the WebSocket snapshot, and reports console
// errors. Usage: node browser-check.mjs [url]
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 9333;
const APP = process.argv[2] ?? "http://127.0.0.1:8090/";
const PROFILE = join(tmpdir(), "aviator-chrome-profile");
rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(
  "/usr/bin/google-chrome",
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--no-first-run",
    "--disable-extensions",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    APP,
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  for (let i = 0; i < 150; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page;
    } catch {
      /* chrome not ready */
    }
    await sleep(100);
  }
  throw new Error("chrome did not start");
}

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok" : "FAIL"} - ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

try {
  const target = await getTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });

  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      consoleErrors.push(msg.params.exceptionDetails?.exception?.description ?? "exception");
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      const text = msg.params.args.map((a) => a.value ?? a.description).join(" ");
      console.log(`  [console.${msg.params.type}] ${text}`);
      if (msg.params.type === "error") consoleErrors.push(text);
    }
    if (msg.method === "Network.webSocketCreated") console.log(`  [ws created] ${msg.params.url}`);
    if (msg.method === "Network.webSocketClosed") console.log(`  [ws closed] code? ${JSON.stringify(msg.params).slice(0, 120)}`);
    if (msg.method === "Network.webSocketFrameError") console.log(`  [ws error] ${msg.params.errorMessage}`);
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.enable");
  const evaluate = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 300));
    return res.result?.result?.value;
  };

  // 1. React mounts.
  let mounted = false;
  for (let i = 0; i < 100 && !mounted; i++) {
    mounted = await evaluate("document.querySelector('#root')?.children.length > 0");
    if (!mounted) await sleep(100);
  }
  check("app mounts", Boolean(mounted));
  await sleep(800);
  const title = await evaluate("document.querySelector('.header-brand')?.textContent?.trim() ?? ''");
  check("header renders", title.includes("AVIATOR"), title);

  // 2. Accept the terms gate (3 buttons) and any consent prompt.
  for (let pass = 0; pass < 4; pass++) {
    const clicked = await evaluate(`(() => {
      const wanted = ["I Agree (Terms)", "I Agree (Privacy)", "I Agree (Age)", "No, I decline", "Yes, allow ads"];
      let n = 0;
      for (const label of wanted) {
        const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
        if (btn) { btn.click(); n++; }
      }
      return n;
    })()`);
    if (!clicked) break;
    await sleep(500);
  }

  // 3. The socket connects and the balance arrives.
  let balance = null;
  for (let i = 0; i < 120; i++) {
    balance = await evaluate("document.querySelector('[data-testid=balance]')?.textContent ?? null");
    if (balance && balance.includes("10,000")) break;
    await sleep(100);
  }
  check("WebSocket snapshot delivers the balance", Boolean(balance && balance.includes("10,000")), balance ?? "none");

  // 4. The game surface is rendered.
  const canvas = await evaluate("Boolean(document.querySelector('canvas.game-canvas'))");
  check("game canvas renders", canvas);
  const betButtons = await evaluate(
    "[...document.querySelectorAll('button')].filter((b) => /BET/i.test(b.textContent)).length",
  );
  check("bet controls render", betButtons >= 2, `${betButtons} buttons`);
  const offline = await evaluate("Boolean(document.querySelector('.offline-banner'))");
  check("no offline banner", !offline);

  // 5. No console errors (Firebase warnings are not errors).
  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | ") || "none");

  await send("Browser.close").catch(() => {});
} finally {
  chrome.kill();
}
process.exit(failures === 0 ? 0 : 1);
