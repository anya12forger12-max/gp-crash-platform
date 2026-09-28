import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket } from "ws";
import type { Server as IOServer } from "socket.io";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import jwt from "jsonwebtoken";
import Redis from "ioredis-mock";

import {
  decideUpgrade,
  extractSocketToken,
  buildUpstreamUrl,
  installUpgradeProxy,
  relay,
  type UpgradeRequestLike,
} from "../src/ws-proxy.js";

const SECRET = "gateway-access-secret-0123456789";
const token = (sub: string, ttl = 3600) => jwt.sign({ sub, role: "player" }, SECRET, { algorithm: "HS256", expiresIn: ttl });
const verify = (t: string) => {
  try {
    const d = jwt.verify(t, SECRET, { algorithms: ["HS256"] });
    if (typeof d === "string" || typeof d.sub !== "string") return { ok: false as const };
    return { ok: true as const, userId: d.sub, deviceId: null, role: "player" };
  } catch {
    return { ok: false as const };
  }
};
const req = (url: string, headers: UpgradeRequestLike["headers"] = {}): UpgradeRequestLike => ({ url, headers });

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

  it("refuses a missing token without contacting upstream", () => {
    // the whole point of deciding before dialling: an unauthenticated socket
    // must never reach the realtime service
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
    const d = decideUpgrade(req(`/ws?token=${token("u1")}`), verify);
    expect(d).toEqual({ action: "proxy", userId: "u1" });
  });
});

describe("upstream url construction", () => {
  it("keeps the token and the socket.io handshake params", () => {
    const t = token("u1");
    const url = new URL(buildUpstreamUrl("http://realtime:3010", req(`/ws?EIO=4&transport=websocket&token=${t}`), t));
    expect(url.protocol).toBe("ws:");
    expect(url.searchParams.get("token")).toBe(t);
    // dropping EIO/transport here would break the socket.io handshake
    expect(url.searchParams.get("EIO")).toBe("4");
    expect(url.searchParams.get("transport")).toBe("websocket");
    expect(url.pathname).toBe("/ws");
  });

  it("uses wss for an https upstream", () => {
    const t = token("u1");
    expect(new URL(buildUpstreamUrl("https://rt.example", req("/ws"), t)).protocol).toBe("wss:");
  });
});

describe("relay", () => {
  /** A minimal WebSocket stand-in: the relay only touches these members. */
  function mockSocket(name: string) {
    const sent: Array<{ data: string | Buffer; binary: boolean }> = [];
    const listeners = new Map<string, Array<(...a: never[]) => void>>();
    return {
      name,
      sent,
      OPEN: 1,
      CONNECTING: 0,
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
      close() { this.readyState = 3; (listeners.get("close") ?? []).forEach((f) => f() as never); },
      fire(ev: string, ...args: unknown[]) {
        (listeners.get(ev) ?? []).forEach((f) => f(...(args as never[])));
      },
    };
  }

  it("forwards client frames to upstream", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    client.fire("message", Buffer.from("bet:place"), false);
    expect(upstream.sent).toEqual([{ data: "bet:place", binary: false }]);
  });

  it("forwards upstream frames to the client", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    upstream.fire("message", Buffer.from("round:tick"), false);
    expect(client.sent).toEqual([{ data: "round:tick", binary: false }]);
  });

  it("preserves binary frames as binary", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    const payload = Buffer.from([0x01, 0x02, 0x03]);
    client.fire("message", payload, true);
    expect(upstream.sent[0]).toEqual({ data: payload, binary: true });
  });

  it("drops frames for a side that is not open, rather than throwing", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    upstream.readyState = 3; // CLOSING
    expect(() => client.fire("message", Buffer.from("x"), false)).not.toThrow();
    expect(upstream.sent).toHaveLength(0);
  });

  it("closes both sides when either closes, so a half-open pair cannot linger", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    client.fire("close");
    expect(client.readyState).toBe(3);
    expect(upstream.readyState).toBe(3);
  });

  it("closes both sides when either errors", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    relay(client as never, upstream as never);
    upstream.fire("error", new Error("upstream died"));
    expect(client.readyState).toBe(3);
    expect(upstream.readyState).toBe(3);
  });

  it("teardown is idempotent", () => {
    const client = mockSocket("client");
    const upstream = mockSocket("upstream");
    const teardown = relay(client as never, upstream as never);
    expect(() => { teardown(); teardown(); }).not.toThrow();
  });
});

/**
 * End-to-end through the gateway, mirroring production exactly: a real socket.io
 * server upstream, the gateway's upgrade proxy in the middle, a real socket.io
 * client in front. Before the proxy existed this path was simply impossible,
 * because a fetch-based HTTP proxy cannot carry a 101 upgrade.
 */
describe("end-to-end through the gateway", () => {
  let realtimeHttp: Server;
  let gatewayHttp: Server;
  let ioServer: IOServer;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const { Server: IoServer } = await import("socket.io");
    realtimeHttp = createServer();
    ioServer = new IoServer(realtimeHttp, { path: "/ws", transports: ["websocket"] });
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
    installUpgradeProxy(
      gatewayHttp,
      { REALTIME_URL: `http://127.0.0.1:${rtPort}` },
      verify,
      { info: () => undefined, warn: () => undefined, error: () => undefined },
    );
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
   * The greeting promise is wired at creation time, NOT after awaiting connect.
   * The upstream emits `connection:ready` the instant the namespace connects, so
   * a listener attached after `connect` misses it. This is the same ordering
   * constraint the web client was built to respect, caught here in a test.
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
    // while `auth` is what the upstream service reads from the handshake payload
    const { socket } = await connectSocket({ query: { token: t }, auth: { token: t } });
    expect(socket.connected).toBe(true);
  });

  it("delivers the upstream greeting through the proxy", async () => {
    const t = token("u2");
    const { hello } = await connectSocket({ query: { token: t }, auth: { token: t } });
    // the greeting survived the whole proxy hop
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
