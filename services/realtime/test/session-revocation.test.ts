import { afterEach, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import Fastify from "fastify";
import { Server as HttpServer } from "node:http";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { EventBus, EventEnvelope } from "@gp/event-bus";
import type { InternalEventType } from "@gp/shared-types";

import { realtimeEnvSchema, type RealtimeEnv } from "../src/env.js";
import { AVIATOR_SERVER_EVENTS } from "../src/aviator.js";
import { buildRealtime, type RealtimeHandle } from "../src/realtime.js";
import type { GameClient } from "../src/game-client.js";

const env: RealtimeEnv = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  GAME_URL: "http://localhost:3003",
  HEARTBEAT_MS: 60_000,
  STALE_SOCKET_MS: 120_000,
  LOG_LEVEL: "silent",
});

const silentLogger = {
  info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined,
};

type StreamHandler = (envelope: EventEnvelope & { type: InternalEventType }) => Promise<void> | void;

class FakeBus {
  streamHandler: StreamHandler | null = null;
  async subscribe(handler: StreamHandler) {
    this.streamHandler = handler;
    return async () => undefined;
  }
  async subscribeChannel() { return async () => undefined; }
  async ping() { return true; }
  async close() { /* noop */ }
  asBus(): EventBus { return this as unknown as EventBus; }
  async emitStream(type: InternalEventType, payload: Record<string, unknown>) {
    await this.streamHandler?.({ id: "test-event", type, payload, publishedAt: new Date().toISOString() });
  }
}

class StubGame implements GameClient {
  async getCurrentRound() {
    return { roundId: "round-1", status: "waiting" as const, startsAt: new Date(0).toISOString() };
  }
  async placeBet(_input: { userId: string; roundId: string; amount: string; autoCashout?: string; idempotencyKey: string }): Promise<never> { throw new Error("not used"); }
  async cashoutBet(_input: { betId: string; userId: string }): Promise<never> { throw new Error("not used"); }
  async cancelBet(_input: { betId: string; userId: string }): Promise<never> { throw new Error("not used"); }
}

/** Mint an access token carrying the live-session claim the auth service adds. */
function sidToken(userId: string, sessionId: string): string {
  return jwt.sign(
    { sub: userId, type: "access", sid: sessionId, role: "player" },
    env.JWT_ACCESS_SECRET,
    { algorithm: "HS256", issuer: "gp-auth", expiresIn: 3600 },
  );
}

let handle: RealtimeHandle | null = null;
let bus: FakeBus | null = null;
const sockets: ClientSocket[] = [];

afterEach(async () => {
  for (const s of sockets) s.disconnect();
  sockets.length = 0;
  if (handle) await handle.shutdown();
  handle = null;
  bus = null;
});

async function start(store: { get(key: string): Promise<string | null> }): Promise<number> {
  const http = Fastify({ logger: false }) as unknown as { server: HttpServer };
  bus = new FakeBus();
  handle = buildRealtime({
    env,
    game: new StubGame(),
    eventBus: bus.asBus(),
    logger: silentLogger,
    httpServer: http.server,
    checkResponsibleGaming: async () => ({ allowed: true }),
    sessionStore: store,
  });
  await new Promise<void>((r) => http.server.listen(0, r));
  return (http.server.address() as { port: number }).port;
}

function canonical(token: string, port: number): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
    setTimeout(() => reject(new Error("connect timeout")), 3000).unref();
  });
}

function legacy(port: number): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      query: { aviator: "1" },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

describe("realtime session revocation", () => {
  it("accepts a token whose session is still live", async () => {
    const port = await start({ get: async (key) => (key === "session:live" ? "user-1" : null) });
    const socket = await canonical(sidToken("user-1", "live"), port);
    expect(socket.connected).toBe(true);
  });

  it("refuses a signed token whose session was revoked", async () => {
    // auth deleted `session:revoked`: a logged-out or suspended user's stolen
    // token must not open a socket for the rest of its TTL.
    const port = await start({ get: async () => null });
    await expect(canonical(sidToken("user-1", "revoked"), port)).rejects.toThrow(/session revoked/);
  });

  it("refuses an unreadable session store rather than fail open", async () => {
    const port = await start({ get: async () => { throw new Error("redis down"); } });
    await expect(canonical(sidToken("user-1", "any"), port)).rejects.toThrow();
  });

  it("refuses a revoked legacy enterRoom token and mints no view token", async () => {
    const port = await start({ get: async () => null });
    const socket = await legacy(port);
    const error = new Promise<{ index: string; message: string }>((resolve) =>
      socket.once(AVIATOR_SERVER_EVENTS.error, resolve));
    const ack = await new Promise<{ ok: boolean; viewToken?: string }>((resolve) =>
      socket.emit("enterRoom", { token: sidToken("user-legacy", "revoked") }, resolve));
    expect(ack.ok).toBe(false);
    expect(ack.viewToken).toBeUndefined();
    expect((await error).message).toMatch(/session revoked/);
  });

  it("emits session:revoked and disconnects the revoked user's live sockets", async () => {
    const sessions: Record<string, string> = {
      "session:live-1": "user-1",
      "session:live-2": "user-1",
      "session:live-other": "user-2",
    };
    const port = await start({ get: async (key) => sessions[key] ?? null });
    const first = await canonical(sidToken("user-1", "live-1"), port);
    const second = await canonical(sidToken("user-1", "live-2"), port);
    const other = await canonical(sidToken("user-2", "live-other"), port);
    // join() is async on the server; let the connection handler settle first
    await new Promise((resolve) => setTimeout(resolve, 20));

    const frames = [first, second].map((socket) =>
      new Promise<void>((resolve) => socket.once("session:revoked", () => resolve())));
    const disconnects = [first, second].map((socket) =>
      new Promise<void>((resolve) => socket.once("disconnect", () => resolve())));
    let otherRevoked = false;
    other.on("session:revoked", () => { otherRevoked = true; });

    await bus!.emitStream("session.revoked", { userId: "user-1" });
    await Promise.all(frames);
    await Promise.all(disconnects);

    expect(first.connected).toBe(false);
    expect(second.connected).toBe(false);
    expect(other.connected).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(otherRevoked).toBe(false);
  });
});
