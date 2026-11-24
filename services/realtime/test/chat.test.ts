import { describe, it, expect, afterEach } from "vitest";
import { CLIENT_EVENTS, SERVER_EVENTS } from "../src/realtime.js";
import { realtimeEnvSchema } from "../src/env.js";
import { buildRealtime, makeToken } from "../src/realtime.js";
import Fastify from "fastify";
import type { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";

const env = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  HEARTBEAT_MS: 50,
  STALE_SOCKET_MS: 200,
  FEED_MAX: 5,
  LOG_LEVEL: "silent",
});

class FakeBus {
  async subscribe() { return async () => undefined; }
  async subscribeChannel() { return async () => undefined; }
  async ping() { return true; }
  async close() {}
}

describe("lobby chat", () => {
  let handle: ReturnType<typeof buildRealtime> | null = null;
  let http: { server: HttpServer } | null = null;
  let sockets: ClientSocket[] = [];

  afterEach(async () => {
    sockets.forEach((s) => s.disconnect());
    sockets = [];
    if (handle) await handle.shutdown();
    if (http) await new Promise<void>((r) => http!.server.close(() => r()));
    handle = null;
    http = null;
  });

  it("broadcasts chat:send as chat:message and snapshots to joiners", async () => {
    const fakeHttp = Fastify({ logger: false }) as unknown as { server: HttpServer };
    http = fakeHttp;
    const game = { placeBet: async () => ({ ok: true }), cashoutBet: async () => ({ ok: true }), cancelBet: async () => ({ ok: true }) } as never;
    handle = buildRealtime({
      env,
      game,
      eventBus: new FakeBus() as never,
      logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      httpServer: fakeHttp.server,
      checkResponsibleGaming: async () => ({ allowed: true }),
      sessionStore: { get: async (key: string) => (key.startsWith("session:") ? key.slice("session:".length) : null) },
    });
    await new Promise<void>((r) => fakeHttp.server.listen(0, r));
    const addr = fakeHttp.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const connect = (token: string) =>
      new Promise<ClientSocket>((res, rej) => {
        const s = ioClient(`http://127.0.0.1:${port}`, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
        sockets.push(s);
        const t = setTimeout(() => rej(new Error("timeout")), 4000);
        s.on("connect", () => { clearTimeout(t); res(s); });
        s.on("connect_error", (e) => { clearTimeout(t); rej(e); });
      });

    const a = await connect(makeToken(env.JWT_ACCESS_SECRET, "user-a"));
    const b = await connect(makeToken(env.JWT_ACCESS_SECRET, "user-b"));

    const received = new Promise<{ username: string; text: string }>((res) => b.once(SERVER_EVENTS.chatMessage, res));
    a.emit(CLIENT_EVENTS.chatSend, { message: "hello lobby" });
    const msg = await received;
    expect(msg.text).toBe("hello lobby");
    expect(msg.username.startsWith("player_")).toBe(true);

    const snapshot = new Promise<{ messages: Array<{ text: string }> }>((res) => {
      const s = ioClient(`http://127.0.0.1:${port}`, { auth: { token: makeToken(env.JWT_ACCESS_SECRET, "user-c") }, transports: ["websocket"], reconnection: false, forceNew: true });
      sockets.push(s);
      s.once(SERVER_EVENTS.chatSnapshot, res);
    });
    const snap = await snapshot;
    expect(snap.messages.some((m) => m.text === "hello lobby")).toBe(true);
  });
});
