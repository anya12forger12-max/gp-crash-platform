import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { Server as IOServer } from "socket.io";
import { randomUUID } from "node:crypto";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import jwt from "jsonwebtoken";

import {
  decideUpgrade,
  extractSocketToken,
  buildUpstreamUrl,
  relay,
  installUpgradeProxy,
  upgradeClientIp,
  redactSocketUrl,
  type UpgradeRequestLike,
} from "../src/ws-proxy.js";
import { parseOrigins } from "../src/cors.js";

const SECRET = "gateway-access-secret-0123456789";
const token = (sub: string, ttl = 3600) =>
  jwt.sign({ sub, role: "player" }, SECRET, { algorithm: "HS256", expiresIn: ttl });
const verify = (t: string) => {
  try {
    const d = jwt.verify(t, SECRET, { algorithms: ["HS256"] });
    if (typeof d === "string" || typeof d.sub !== "string") return { ok: false as const };
    return { ok: true as const, userId: d.sub };
  } catch {
    return { ok: false as const };
  }
};
const req = (url: string, headers: UpgradeRequestLike["headers"] = {}): UpgradeRequestLike => ({ url, headers });
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe("websocket token redaction", () => {
  it("redacts both the access token and the legacy cert in a logged upgrade URL", () => {
    const t = token("redact-me");
    expect(redactSocketUrl(`/ws?EIO=4&transport=websocket&token=${t}`)).toBe("/ws?EIO=4&transport=websocket&token=[redacted]");
    expect(redactSocketUrl("/socket.io/?token=abc&cert=xyz")).toBe("/socket.io/?token=[redacted]&cert=[redacted]");
  });

  it("does not write a refused handshake's JWT into the logger", async () => {
    const warns: unknown[] = [];
    const gw = createServer();
    installUpgradeProxy(gw, {
      env: {},
      verify: () => ({ ok: false as const }),
      log: {
        info: () => undefined,
        warn: (obj) => { warns.push(obj); },
        error: () => undefined,
      },
      rateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
    });
    await new Promise<void>((r) => gw.listen(0, r));
    const p = (gw.address() as { port: number }).port;
    const jwt = token("leak-check");
    await new Promise<void>((resolve) => {
      const client = new WebSocket(`ws://127.0.0.1:${p}/ws?EIO=4&transport=websocket&token=${jwt}`);
      const done = () => { client.terminate(); resolve(); };
      client.once("unexpected-response", done);
      client.once("open", done);
      client.once("error", done);
    });
    await new Promise<void>((r) => gw.close(() => r()));
    expect(warns.length).toBeGreaterThan(0);
    expect(JSON.stringify(warns)).not.toContain(jwt);
    expect(JSON.stringify(warns)).toContain("[redacted]");
  });
});

describe("upgrade client IP", () => {
  const upgrade = (peer: string, headers: UpgradeRequestLike["headers"] = {}): UpgradeRequestLike => ({
    url: "/ws", headers, socket: { remoteAddress: peer },
  });

  it("ignores forwarding headers from an untrusted peer", () => {
    // a client that can reach the gateway directly can rotate these at will
    expect(upgradeClientIp(upgrade("203.0.113.7", { "x-real-ip": "198.51.100.9" }), ["127.0.0.1"])).toBe("203.0.113.7");
    expect(upgradeClientIp(upgrade("203.0.113.7", { "x-forwarded-for": "198.51.100.9, 10.0.0.1" }), ["127.0.0.1"])).toBe("203.0.113.7");
  });

  it("uses the trusted proxy's rightmost hop, never the client-supplied leftmost", () => {
    expect(upgradeClientIp(upgrade("127.0.0.1", { "x-forwarded-for": "198.51.100.9, 203.0.113.7" }), ["127.0.0.1"])).toBe("203.0.113.7");
    expect(upgradeClientIp(upgrade("127.0.0.1", { "x-real-ip": "203.0.113.7" }), ["127.0.0.1"])).toBe("203.0.113.7");
    expect(upgradeClientIp(upgrade("127.0.0.1"), ["127.0.0.1"])).toBe("127.0.0.1");
  });
});

describe("token extraction", () => {
  it("reads a token from the query string", () => {
    expect(extractSocketToken(req(`/ws?EIO=4&transport=websocket&token=${token("u1")}`))).toBeTruthy();
  });

  it("tolerates a bearer prefix in the query", () => {
    const t = token("u1");
    expect(extractSocketToken(req(`/ws?token=Bearer ${t}`))).toBe(t);
  });

  it("reads a token from a subprotocol header", () => {
    const t = token("u1");
    expect(extractSocketToken(req("/ws", { "sec-websocket-protocol": `bearer.${t}` }))).toBe(t);
  });

  it("returns null when there is no token at all", () => {
    expect(extractSocketToken(req("/ws?EIO=4"))).toBeNull();
  });

  it("does not treat an empty token as present", () => {
    expect(extractSocketToken(req("/ws?token="))).toBeNull();
  });
});

describe("upgrade decision", () => {
  it("refuses a non-websocket path", () => {
    expect(decideUpgrade(req("/api/wallet/balance"), verify)).toMatchObject({ action: "refuse", status: 404 });
  });

  it("refuses a missing token", () => {
    expect(decideUpgrade(req("/ws"), verify)).toMatchObject({ action: "refuse", status: 401 });
  });

  it("refuses an invalid token", () => {
    expect(decideUpgrade(req(`/ws?token=${token("u1")}`), () => ({ ok: false as const })))
      .toMatchObject({ action: "refuse", status: 401 });
  });

  it("refuses an expired token", () => {
    const t = jwt.sign({ sub: "u1" }, SECRET, { algorithm: "HS256", expiresIn: -60 });
    expect(decideUpgrade(req(`/ws?token=${t}`), verify)).toMatchObject({ action: "refuse", status: 401 });
  });

  it("refuses a token signed with the wrong secret", () => {
    const forged = jwt.sign({ sub: "admin" }, "not-the-secret-at-all", { algorithm: "HS256" });
    expect(decideUpgrade(req(`/ws?token=${forged}`), verify)).toMatchObject({ action: "refuse", status: 401 });
  });

  it("proxies a valid token and reports the identity", () => {
    expect(decideUpgrade(req(`/ws?token=${token("u1")}`), verify)).toEqual({ action: "proxy", userId: "u1" });
  });

  it("refuses an aviator=1 downgrade marker on the canonical /ws path", () => {
    expect(decideUpgrade(req(`/ws?token=${token("u1")}&aviator=1`), verify))
      .toMatchObject({ action: "refuse", status: 403, reason: "aviator marker not allowed on /ws" });
    // The legacy path is still the only place that marker belongs.
    expect(decideUpgrade(req("/socket.io/?EIO=4&aviator=1"), verify)).toMatchObject({ action: "proxy", legacy: true });
  });

  it("lets a tokenless legacy Aviator Socket.IO upgrade through, marked for late auth", () => {
    expect(decideUpgrade(req("/socket.io/?EIO=4&transport=websocket"), verify)).toEqual({
      action: "proxy", userId: "", legacy: true,
    });
    expect(decideUpgrade(req("/socket.io?EIO=4&transport=polling"), verify)).toMatchObject({ action: "proxy", legacy: true });
    // The canonical path must keep refusing anonymous upgrades.
    expect(decideUpgrade(req("/ws"), verify)).toMatchObject({ action: "refuse", status: 401 });
  });

  it("accepts only allowlisted browser Origins", () => {
    const cors = parseOrigins("https://play.example.com, http://localhost:5173", false);
    const url = `/ws?token=${token("u1")}`;
    expect(decideUpgrade(req(url, { origin: "https://evil.example" }), verify, cors))
      .toMatchObject({ action: "refuse", status: 403, reason: "origin not allowed" });
    // Header casing varies between Node and test fakes.
    expect(decideUpgrade(req(url, { Origin: "https://play.example.com" }), verify, cors))
      .toEqual({ action: "proxy", userId: "u1" });
    // Non-browser clients send no Origin at all and keep working.
    expect(decideUpgrade(req(url), verify, cors)).toEqual({ action: "proxy", userId: "u1" });
  });
});

describe("upstream url construction", () => {
  it("keeps the token and the socket.io handshake params", () => {
    const t = token("u1");
    const url = new URL(buildUpstreamUrl("http://realtime:3010", req(`/ws?EIO=4&transport=websocket&token=${t}`), t));
    expect(url.protocol).toBe("ws:");
    expect(url.searchParams.get("token")).toBe(t);
    // dropping EIO/transport would break the socket.io handshake
    expect(url.searchParams.get("EIO")).toBe("4");
    expect(url.searchParams.get("transport")).toBe("websocket");
    /**
     * The upstream path is Socket.IO's mount point, **not** the `/ws` the client
     * dialled.
     *
     * This assertion used to be `expect(url.pathname).toBe("/ws")` -- it encoded the
     * defect as the contract. The realtime service mounts Socket.IO at its default, so
     * forwarding `/ws` upstream asked it for a path it does not serve, and every
     * deployed browser client failed to connect. The two suites missed it because the
     * direct socket suite dialled realtime itself, where the default path matched.
     *
     * `/ws` remains the gateway's *public* path; translating it is this gateway's job.
     */
    expect(url.pathname).toBe("/socket.io/");
  });

  it("can omit the token from the upstream URL so upstream logs stay clean", () => {
    const t = token("u1");
    const url = new URL(buildUpstreamUrl("http://realtime:3010", req(`/ws?token=${t}`), t, "/socket.io/", false, false));
    expect(url.searchParams.get("token")).toBeNull();
    expect(url.searchParams.get("EIO")).toBeNull();
  });

  it("carries any extra handshake params the client sent", () => {
    const t = token("u1");
    // Socket.IO's own query, not just EIO/transport -- a proxy that reconstructs the
    // query by hand drops parameters it was not told about
    const url = new URL(
      buildUpstreamUrl(
        "http://realtime:3010",
        req(`/ws?EIO=4&transport=websocket&t=${randomUUID()}&token=${t}`),
        t,
      ),
    );
    expect(url.searchParams.get("EIO")).toBe("4");
    expect(url.searchParams.get("transport")).toBe("websocket");
    expect(url.searchParams.get("token")).toBe(t);
  });

  it("uses wss for an https upstream", () => {
    expect(new URL(buildUpstreamUrl("https://rt.example", req("/ws"), token("u1"))).protocol).toBe("wss:");
  });

  it("strips a smuggled aviator marker from a canonical upstream URL", () => {
    const t = token("u1");
    const url = new URL(buildUpstreamUrl(
      "http://realtime:3010",
      req(`/ws?EIO=4&transport=websocket&token=${t}&aviator=1`),
      t,
      "/socket.io/",
      false,
      false,
    ));
    expect(url.searchParams.has("aviator")).toBe(false);
    expect(url.searchParams.get("EIO")).toBe("4");
  });

  it("tags a legacy Aviator upgrade with aviator=1 and keeps its session params", () => {
    const url = new URL(buildUpstreamUrl(
      "http://realtime:3010",
      req("/socket.io/?EIO=4&transport=polling&sid=abc123"),
      "",
      "/socket.io/",
      true,
    ));
    expect(url.pathname).toBe("/socket.io/");
    expect(url.searchParams.get("aviator")).toBe("1");
    expect(url.searchParams.get("sid")).toBe("abc123");
    expect(url.searchParams.get("EIO")).toBe("4");
    expect(url.searchParams.get("transport")).toBe("polling");
    expect(url.searchParams.has("token")).toBe(false);
  });
});

describe("upstream identity headers", () => {
  async function headersSeenUpstream(url: string): Promise<IncomingHttpHeaders> {
    const upstream = new WebSocketServer({ port: 0 });
    await new Promise<void>((r) => upstream.once("listening", r));
    const seen = new Promise<IncomingHttpHeaders>((resolve) => {
      upstream.once("connection", (_sock, req) => resolve(req.headers));
    });
    const gateway = createServer();
    installUpgradeProxy(gateway, {
      env: { REALTIME_URL: `http://127.0.0.1:${(upstream.address() as { port: number }).port}` },
      verify,
      log: quiet,
      rateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
    });
    await new Promise<void>((r) => gateway.listen(0, r));
    const client = new WebSocket(`ws://127.0.0.1:${(gateway.address() as { port: number }).port}${url}`);
    try {
      await new Promise<void>((resolve, reject) => {
        client.once("open", () => resolve());
        client.once("unexpected-response", () => reject(new Error("upgrade refused")));
        client.once("error", reject);
      });
      return await seen;
    } finally {
      client.terminate();
      await new Promise<void>((r) => gateway.close(() => r()));
      await new Promise<void>((r) => upstream.close(() => r()));
    }
  }

  it("binds a canonical socket to the verified gateway identity", async () => {
    const t = token("bound-user");
    const headers = await headersSeenUpstream(`/ws?EIO=4&transport=websocket&token=${t}`);
    expect(headers["x-gateway-token"]).toBe(t);
    expect(headers["x-gateway-user-id"]).toBe("bound-user");
  });

  it("does not attach identity headers to a legacy late-auth socket", async () => {
    const headers = await headersSeenUpstream("/socket.io/?EIO=4&transport=websocket");
    expect(headers["x-gateway-token"]).toBeUndefined();
    expect(headers["x-gateway-user-id"]).toBeUndefined();
  });
});

describe("relay", () => {
  /** A minimal WebSocket stand-in: relay only touches these members. */
  function mockSocket() {
    const sent: Array<{ data: string | Buffer; binary: boolean }> = [];
    const listeners = new Map<string, Array<(...a: never[]) => void>>();
    return {
      sent,
      OPEN: 1,
      readyState: 1,
      on(ev: string, fn: (...a: never[]) => void) {
        const l = listeners.get(ev) ?? [];
        l.push(fn);
        listeners.set(ev, l);
        return this;
      },
      send(data: string | Buffer, opts?: { binary?: boolean }) {
        sent.push({ data, binary: opts?.binary === true });
      },
      close() {
        this.readyState = 3;
        (listeners.get("close") ?? []).forEach((f) => f() as never);
      },
      fire(ev: string, ...args: unknown[]) {
        (listeners.get(ev) ?? []).forEach((f) => f(...(args as never[])));
      },
    };
  }

  it("forwards client frames to upstream", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    client.fire("message", Buffer.from("bet:place"), false);
    expect(upstream.sent).toEqual([{ data: "bet:place", binary: false }]);
  });

  it("forwards upstream frames to the client", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    upstream.fire("message", Buffer.from("round:tick"), false);
    expect(client.sent).toEqual([{ data: "round:tick", binary: false }]);
  });

  it("preserves binary frames as binary", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    const payload = Buffer.from([0x01, 0x02, 0x03]);
    client.fire("message", payload, true);
    expect(upstream.sent[0]).toEqual({ data: payload, binary: true });
  });

  it("drops frames for a side that is not open, rather than throwing", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    upstream.readyState = 3;
    expect(() => client.fire("message", Buffer.from("x"), false)).not.toThrow();
    expect(upstream.sent).toHaveLength(0);
  });

  it("closes both sides when either closes, so a half-open pair cannot linger", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    client.fire("close");
    expect(client.readyState).toBe(3);
    expect(upstream.readyState).toBe(3);
  });

  it("closes both sides when either errors", () => {
    const client = mockSocket();
    const upstream = mockSocket();
    relay(client as never, upstream as never);
    upstream.fire("error", new Error("upstream died"));
    expect(client.readyState).toBe(3);
  });

  it("teardown is idempotent", () => {
    const teardown = relay(mockSocket() as never, mockSocket() as never);
    expect(() => { teardown(); teardown(); }).not.toThrow();
  });
});

/**
 * End-to-end through the gateway, mirroring production: a real socket.io server
 * upstream, the gateway's upgrade proxy in the middle, a real client in front.
 * Before the proxy existed this path was impossible, because a fetch-based HTTP
 * proxy cannot carry a 101 upgrade.
 */
describe("end-to-end through the gateway", () => {
  let realtimeHttp: Server;
  let gatewayHttp: Server;
  let ioServer: IOServer;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    realtimeHttp = createServer();
    /**
     * Mounted at Socket.IO's **default** path, exactly as the realtime service is.
     *
     * This fake used to be mounted at `/ws` -- the path the *client* dials -- so it
     * agreed with the client's view of the world and the proxy's failure to translate
     * was invisible: the fake served whatever the proxy asked for. A stand-in
     * configured to match the expectation cannot contradict it.
     *
     * With the fake faithful, the gateway has to do the translation, which is its job.
     */
    ioServer = new IOServer(realtimeHttp, { transports: ["websocket"] });
    ioServer.use((sock, next) => {
      const t = sock.handshake.query.token ?? (sock.handshake.auth as { token?: string } | undefined)?.token;
      if (typeof t !== "string" || !t) return next(Object.assign(new Error("no token"), { data: { code: 401 } }));
      try {
        const d = jwt.verify(t, SECRET, { algorithms: ["HS256"] });
        if (typeof d === "string" || typeof d.sub !== "string") return next(new Error("bad token"));
        (sock.data as { userId?: string }).userId = d.sub;
        next();
      } catch {
        next(new Error("bad token"));
      }
    });
    ioServer.on("connection", (sock) => {
      sock.emit("connection:ready", { userId: sock.data.userId, heartbeatMs: 25_000, feed: [] });
      sock.on("app:ping", (_p: unknown, ack?: (r: unknown) => void) => ack?.({ ok: true, at: 123 }));
    });
    await new Promise<void>((r) => realtimeHttp.listen(0, r));
    const rtPort = (realtimeHttp.address() as { port: number }).port;

    gatewayHttp = createServer();
    installUpgradeProxy(gatewayHttp, {
      env: { REALTIME_URL: `http://127.0.0.1:${rtPort}` },
      verify,
      log: quiet,
      rateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
    });
    await new Promise<void>((r) => gatewayHttp.listen(0, r));
  }, 20_000);

  afterAll(async () => {
    openSockets.forEach((s) => s.disconnect());
    await new Promise<void>((r) => ioServer.close(() => r()));
    await new Promise<void>((r) => realtimeHttp.close(() => r()));
    await new Promise<void>((r) => gatewayHttp.close(() => r()));
  });

  const gwPort = () => (gatewayHttp.address() as { port: number }).port;

  /**
   * The greeting promise is wired at creation time, NOT after awaiting connect:
   * the upstream emits `connection:ready` the instant the namespace connects, so
   * a listener attached after `connect` misses it. This is the same ordering
   * constraint the web client is built to respect.
   */
  function connectSocket(opts: { query?: Record<string, string>; auth?: Record<string, string> }): Promise<{
    socket: ClientSocket;
    hello: Promise<{ userId: string }>;
  }> {
    const socket = ioClient(`http://127.0.0.1:${gwPort()}`, {
      path: "/ws",
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      timeout: 8000,
      ...opts,
    });
    openSockets.push(socket);
    const hello = new Promise<{ userId: string }>((resolve) => {
      socket.once("connection:ready", resolve as never);
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("handshake timed out")), 9000);
      socket.on("connect", () => { clearTimeout(timer); resolve({ socket, hello }); });
      socket.on("connect_error", (e) => { clearTimeout(timer); reject(new Error(e.message)); });
    });
  }

  it("carries an authenticated socket.io handshake through the gateway", async () => {
    const t = token("u1");
    // query AND auth: the gateway authenticates pre-upgrade from the query,
    // while the upstream service reads the handshake payload
    const { socket } = await connectSocket({ query: { token: t }, auth: { token: t } });
    expect(socket.connected).toBe(true);
  });

  it("delivers the upstream greeting through the proxy", async () => {
    const t = token("u2");
    const { hello } = await connectSocket({ query: { token: t }, auth: { token: t } });
    expect((await hello).userId).toBe("u2");
  });

  it("relays a client frame upstream through the proxy", async () => {
    const t = token("u3");
    const { socket } = await connectSocket({ query: { token: t }, auth: { token: t } });
    const reply = await new Promise<{ ok: boolean }>((resolve) => {
      socket.emit("app:ping", {}, resolve as never);
      setTimeout(() => resolve({ ok: false }), 5000);
    });
    expect(reply.ok).toBe(true);
  });

  it("refuses an unauthenticated upgrade at the gateway", async () => {
    await expect(connectSocket({})).rejects.toThrow();
  });

  it("refuses a forged token before dialling upstream", async () => {
    const forged = jwt.sign({ sub: "attacker" }, "not-the-secret", { algorithm: "HS256" });
    await expect(connectSocket({ query: { token: forged }, auth: { token: forged } })).rejects.toThrow();
  });

  it("refuses an expired token", async () => {
    const expired = jwt.sign({ sub: "u1" }, SECRET, { algorithm: "HS256", expiresIn: -60 });
    await expect(connectSocket({ query: { token: expired }, auth: { token: expired } })).rejects.toThrow();
  });
});

describe("upgrade rate limiting", () => {
  /**
   * A WebSocket upgrade never reaches Fastify's preHandler, so the gateway's
   * per-request rate limiter does not run for /ws. Without a separate budget,
   * /ws is an unthrottled way to open connections, each costing an upstream
   * socket, a room membership and a heartbeat timer.
   */
  it("refuses with 429 and does so BEFORE the auth path", async () => {
    const rt = createServer();
    const srv = new IOServer(rt, { transports: ["websocket"] });
    srv.on("connection", (s) => s.emit("connection:ready", { userId: "u", heartbeatMs: 1, feed: [] }));
    await new Promise<void>((r) => rt.listen(0, r));
    const rtPort = (rt.address() as { port: number }).port;

    let rateCalls = 0;
    let verifyCalls = 0;
    const gw = createServer();
    installUpgradeProxy(gw, {
      env: { REALTIME_URL: `http://127.0.0.1:${rtPort}` },
      verify: (t) => { verifyCalls += 1; return verify(t); },
      log: quiet,
      rateLimit: async () => {
        rateCalls += 1;
        return rateCalls > 1 ? { allowed: false, retryAfterMs: 30_000 } : { allowed: true, retryAfterMs: 0 };
      },
    });
    await new Promise<void>((r) => gw.listen(0, r));
    const p = (gw.address() as { port: number }).port;
    const t = token("u9");

    // a raw ws client, because socket.io's connect_error does not surface the
    // HTTP status and the 429 itself is what is under test
    const upgrade = () =>
      new Promise<{ ok: boolean; status?: number; retryAfter?: string }>((resolve) => {
        const c = new WebSocket(`ws://127.0.0.1:${p}/ws?EIO=4&transport=websocket&token=${t}`);
        c.once("open", () => { c.close(); resolve({ ok: true }); });
        c.once("unexpected-response", (_rq, res) => {
          c.terminate();
          resolve({ ok: false, status: res.statusCode, retryAfter: res.headers["retry-after"] as string });
        });
        c.once("error", () => resolve({ ok: false }));
        setTimeout(() => { c.terminate(); resolve({ ok: false }); }, 5000);
      });

    expect((await upgrade()).ok).toBe(true);

    const refused = await upgrade();
    expect(refused.ok).toBe(false);
    expect(refused.status).toBe(429);
    // retry-after makes the refusal actionable rather than opaque
    expect(Number(refused.retryAfter)).toBeGreaterThan(0);
    // the limit must run before the auth path, so a flood never reaches
    // token verification
    expect(verifyCalls).toBe(1);

    await new Promise<void>((r) => srv.close(() => r()));
    await new Promise<void>((r) => rt.close(() => r()));
    await new Promise<void>((r) => gw.close(() => r()));
  }, 20_000);

  it("derives a non-spoofable client IP for the upgrade budget", async () => {
    const rt = createServer();
    const srv = new IOServer(rt, { transports: ["websocket"] });
    await new Promise<void>((r) => rt.listen(0, r));
    const seen: string[] = [];
    const gw = createServer();
    installUpgradeProxy(gw, {
      env: {
        REALTIME_URL: `http://127.0.0.1:${(rt.address() as { port: number }).port}`,
        TRUSTED_PROXY_IPS: "127.0.0.1,::1,::ffff:127.0.0.1",
      },
      verify,
      log: quiet,
      rateLimit: async (ip) => { seen.push(ip); return { allowed: false, retryAfterMs: 30_000 }; },
    });
    await new Promise<void>((r) => gw.listen(0, r));
    const p = (gw.address() as { port: number }).port;
    const attempt = (headers: Record<string, string>) =>
      new Promise<void>((resolve) => {
        const c = new WebSocket(`ws://127.0.0.1:${p}/ws?EIO=4&transport=websocket&token=${token("u")}`, { headers });
        c.once("unexpected-response", () => { c.terminate(); resolve(); });
        c.once("open", () => { c.close(); resolve(); });
        c.once("error", () => resolve());
        setTimeout(() => { c.terminate(); resolve(); }, 5000);
      });
    // X-Real-IP (set by nginx to $remote_addr) wins over a spoofable XFF.
    await attempt({ "x-real-ip": "198.51.100.7", "x-forwarded-for": "1.2.3.4" });
    // Without X-Real-IP, the rightmost XFF hop is the one nginx appended, not
    // the client-controlled leftmost value.
    await attempt({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" });
    expect(seen).toEqual(["198.51.100.7", "203.0.113.9"]);

    await new Promise<void>((r) => srv.close(() => r()));
    await new Promise<void>((r) => rt.close(() => r()));
    await new Promise<void>((r) => gw.close(() => r()));
  }, 20_000);

  it("fails closed when the rate limiter throws, so a Redis blip cannot open an unthrottled socket path", async () => {
    // A limiter outage refuses NEW upgrades; sockets already connected keep
    // running. That is the safe side to fail on -- the REST path does the same.
    const rt = createServer();
    const srv = new IOServer(rt, { transports: ["websocket"] });
    await new Promise<void>((r) => rt.listen(0, r));
    const rtPort = (rt.address() as { port: number }).port;

    const gw = createServer();
    installUpgradeProxy(gw, {
      env: { REALTIME_URL: `http://127.0.0.1:${rtPort}` },
      verify,
      log: quiet,
      rateLimit: async () => { throw new Error("redis down"); },
    });
    await new Promise<void>((r) => gw.listen(0, r));
    const p = (gw.address() as { port: number }).port;

    const refused = await new Promise<{ status?: number }>((resolve) => {
      const c = new WebSocket(`ws://127.0.0.1:${p}/ws?EIO=4&transport=websocket`);
      c.once("unexpected-response", (_rq, res) => { c.terminate(); resolve({ status: res.statusCode }); });
      c.once("open", () => { c.close(); resolve({ status: 101 }); });
      c.once("error", () => resolve({}));
      setTimeout(() => { c.terminate(); resolve({}); }, 5000);
    });
    expect(refused.status).toBe(429);

    await new Promise<void>((r) => srv.close(() => r()));
    await new Promise<void>((r) => rt.close(() => r()));
    await new Promise<void>((r) => gw.close(() => r()));
  }, 20_000);
});

describe("upgrade origin allowlist", () => {
  it("rejects an unlisted Origin with 403 before dialling the realtime service", async () => {
    const rt = createServer();
    const upstream = new IOServer(rt, { transports: ["websocket"] });
    let upstreamConnections = 0;
    // Count raw TCP upgrades, not Socket.IO namespace connections: a raw ws
    // client proves the proxy dialled upstream without speaking EIO's handshake.
    rt.on("connection", () => { upstreamConnections += 1; });
    await new Promise<void>((r) => rt.listen(0, r));

    const gw = createServer();
    installUpgradeProxy(gw, {
      env: {
        REALTIME_URL: `http://127.0.0.1:${(rt.address() as { port: number }).port}`,
        CORS_ORIGIN: "https://play.example.com",
        NODE_ENV: "test",
      },
      verify,
      log: quiet,
      rateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
    });
    await new Promise<void>((r) => gw.listen(0, r));
    const p = (gw.address() as { port: number }).port;
    const clients: WebSocket[] = [];

    const attempt = (origin: string) =>
      new Promise<{ status?: number; open: boolean }>((resolve) => {
        const c = new WebSocket(`ws://127.0.0.1:${p}/ws?EIO=4&transport=websocket&token=${token("u1")}`, {
          headers: { Origin: origin },
        });
        clients.push(c);
        c.once("open", () => resolve({ open: true }));
        c.once("unexpected-response", (_rq, res) => {
          c.terminate();
          resolve({ open: false, status: res.statusCode });
        });
        c.once("error", () => resolve({ open: false }));
        setTimeout(() => { c.terminate(); resolve({ open: false }); }, 5000);
      });

    try {
      const denied = await attempt("https://evil.example");
      expect(denied).toEqual({ open: false, status: 403 });
      // No upstream socket may be opened for a refused Origin.
      expect(upstreamConnections).toBe(0);

      const allowed = await attempt("https://play.example.com");
      expect(allowed.open).toBe(true);
      await new Promise<void>((r) => setTimeout(r, 100));
      expect(upstreamConnections).toBe(1);
    } finally {
      for (const c of clients) c.terminate();
      await new Promise<void>((r) => gw.close(() => r()));
      await new Promise<void>((r) => upstream.close(() => r()));
      await new Promise<void>((r) => rt.close(() => r()));
    }
  }, 20_000);
});

describe("security headers", () => {
  it("the gateway sets baseline security headers on every response", async () => {
    // asserted at the gateway because it fronts every other service: whatever it
    // forgets here, all of them inherit
    const { buildGateway } = await import("../src/app.js");
    const { gatewayEnvSchema } = await import("../src/env.js");
    const Redis = (await import("ioredis-mock")).default;
    const env = gatewayEnvSchema.parse({
      NODE_ENV: "test",
      JWT_ACCESS_SECRET: "gateway-access-secret-0123456789",
      ADMIN_JWT_SECRET: "admin-secret-0123456789abcdef",
      SERVICE_TOKEN: "0123456789abcdef0123456789",
      JWT_REFRESH_SECRET: "gateway-refresh-secret-0123456789",
      REDIS_URL: "redis://localhost:6379",
      CORS_ORIGIN: "http://localhost:5173",
      LOG_LEVEL: "silent",
    });
    const app = await buildGateway({ env, redis: new Redis() as never });
    const res = await app.inject({ method: "GET", url: "/v1/health" });

    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    // the server must not advertise its stack
    expect(res.headers["x-powered-by"]).toBeUndefined();
    await app.close();
  });
});
