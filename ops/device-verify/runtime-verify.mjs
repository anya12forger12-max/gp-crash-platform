import fs from "node:fs";
import WebSocket from "/home/anya/rudra/gp-audit-runtime/node_modules/.pnpm/ws@8.22.2/node_modules/ws/index.js";

const origin = fs.readFileSync("/home/anya/.gp-gateway-url.txt", "utf8").trim();
const cdpPort = process.env.GP_CDP_PORT || "9223";
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const page = targets.find((t) => t.type === "page" && /^https?:\/\/localhost/.test(t.url));
if (!page) throw new Error("signed WebView page target not found");

const cdp = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  cdp.once("open", resolve);
  cdp.once("error", reject);
});

let nextId = 1;
const pending = new Map();
cdp.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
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

async function evaluate(expression) {
  const result = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "evaluation failed");
  }
  return result.result.value;
}

const badLoginStatus = await evaluate(`
  fetch(${JSON.stringify(origin + "/v1/auth/login")}, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      login: "definitely_missing_user",
      password: "WrongPass123",
      deviceId: "emulator-qa-device-001",
      appVersion: "0.2.0"
    })
  }).then((r) => r.status)
`);

const user = `qav${Date.now().toString().slice(-7)}`;
const auth = await evaluate(`
  (async () => {
    const body = {
      username: ${JSON.stringify(user)},
      email: ${JSON.stringify(user + "@example.test")},
      password: "TestPass123",
      deviceId: "emulator-qa-device-001",
      appVersion: "0.2.0"
    };
    const register = await fetch(${JSON.stringify(origin + "/v1/auth/register")}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }).then((r) => r.status);
    const loginRes = await fetch(${JSON.stringify(origin + "/v1/auth/login")}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        login: body.username,
        password: body.password,
        deviceId: body.deviceId,
        appVersion: body.appVersion
      })
    });
    const login = loginRes.status;
    const json = await loginRes.json();
    return { register, login, token: json?.data?.tokens?.accessToken ?? null };
  })()
`);

let socket = { connected: false, reason: "no token" };
if (auth.token) {
  socket = await evaluate(`
    new Promise((resolve) => {
      const token = ${JSON.stringify(auth.token)};
      const ws = new WebSocket(
        ${JSON.stringify(origin.replace("https://", "wss://") + "/ws/?EIO=4&transport=websocket&token=")} +
        encodeURIComponent(token)
      );
      const samples = [];
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        resolve({ connected: false, reason: "timeout", samples });
      }, 12000);
      ws.onmessage = (event) => {
        const data = String(event.data);
        if (samples.length < 6) samples.push(data.slice(0, 80));
        if (data.startsWith("0")) {
          ws.send("40");
          return;
        }
        if (data.startsWith("40")) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve({ connected: true, reason: "socket.io connect" });
        } else if (data.startsWith("4") && data.includes("UNAUTHORIZED")) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve({ connected: false, reason: "unauthorized" });
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        resolve({ connected: false, reason: "error" });
      };
      ws.onopen = () => {};
    })
  `);
}

const result = {
  page: page.url,
  userAgent: (await evaluate("navigator.userAgent")).includes("wv"),
  dummyLoginStatus: badLoginStatus,
  registerStatus: auth.register,
  loginStatus: auth.login,
  tokenReceived: Boolean(auth.token),
  socket,
};
console.log(JSON.stringify(result, null, 2));
cdp.close();

// Print-only diagnostics cannot gate a release: a failed login or a socket
// that never connected must give the shell wrapper a non-zero exit status.
const ok =
  result.userAgent &&
  result.dummyLoginStatus === 401 &&
  result.registerStatus === 201 &&
  result.loginStatus === 200 &&
  result.tokenReceived &&
  result.socket?.connected === true;
if (!ok) process.exit(1);
