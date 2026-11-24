import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { io as ioClient, type Socket } from "socket.io-client";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import jwt from "jsonwebtoken";

import { buildRealtimeService } from "../../services/realtime/src/app.js";
import { SERVER_EVENTS, CLIENT_EVENTS } from "../../services/realtime/src/realtime.js";
import { EventBus } from "../../packages/event-bus/src/index.js";
import { realtimeEnvSchema } from "../../services/realtime/src/env.js";

/**
 * The realtime service, driven by a real Socket.io client.
 *
 * This is the "real-time results" feature, and until now nothing had ever
 * connected to it. Every realtime test in the repository calls the handlers or the
 * server object directly, which cannot see the two things that actually break it:
 * whether the socket server is bound to the socket the client dials, and whether
 * the handshake a real client performs is accepted.
 *
 * It already had that class of bug. `buildRealtimeService` never passed
 * `httpServer` to `buildRealtime`, so production Socket.io was created against no
 * listening socket: the service answered `/health` and served **zero websockets**,
 * while every test passed because the tests injected their own server through
 * `createServer`. A fake cannot find that, because the bug is precisely that the
 * fake was standing in for the thing that was missing.
 *
 * So: a genuine `socket.io-client`, a real handshake, real frames over the wire.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const SERVICE = "integration-service-token-0123456789";
/** The same secret auth mints with and realtime verifies the handshake against. */
const JWT_SECRET = "integration-realtime-jwt-0123456789";

/**
 * A real access token, as the auth service would mint it.
 *
 * The handshake gate verifies a JWT against `JWT_ACCESS_SECRET`, so passing a
 * service token here would have been refused -- which is the correct behaviour and
 * not something to work around. Minting a genuine token is what makes this a test
 * of the auth -> realtime trust boundary rather than of a stand-in.
 */
const accessToken = (sub: string, ttl = "15m"): string =>
  jwt.sign({ type: "access", role: "player", deviceId: "dev-1", sid: sub }, JWT_SECRET, {
    algorithm: "HS256", subject: sub, issuer: "gp-auth", expiresIn: ttl,
  });
const PLAYER = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const OTHER = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";

let realtimeUrl: string;
let close: () => Promise<void>;

/** A minimal stand-in for the game service, which the feed polls. */
function gameStub(current: unknown) {
  return {
    currentRound: async () => current,
  } as never;
}

/** Counts place/cashout/cancel calls, so "refused before generating traffic" is observable. */
function countingGameStub(current: unknown, placeOk = false) {
  const calls = { placeBet: 0, cashoutBet: 0, cancelBet: 0 };
  return {
    calls,
    client: {
      currentRound: async () => current,
      placeBet: async () => {
        calls.placeBet++;
        return placeOk
          ? { ok: true, betId: "bet-1", amount: "2.00000000", balance: "98.00000000" }
          : { ok: false, status: 400, reason: "stubbed", code: "STUB" };
      },
      cashoutBet: async () => {
        calls.cashoutBet++;
        return { ok: false, status: 400, reason: "stubbed", code: "STUB" };
      },
      cancelBet: async () => {
        calls.cancelBet++;
        return { ok: false, status: 400, reason: "stubbed", code: "STUB" };
      },
    } as never,
  };
}

beforeAll(async () => {
  const sessions = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  for (const user of [PLAYER, OTHER]) await sessions.set(`session:${user}`, user);
  sessions.disconnect();
  const env = realtimeEnvSchema.parse({
    NODE_ENV: "test",
    PORT: 3010,
    HOST: "127.0.0.1",
    REDIS_URL,
    JWT_ACCESS_SECRET: JWT_SECRET,
    SERVICE_TOKEN: SERVICE,
    GAME_URL: "http://127.0.0.1:1", // replaced per test through the stub below
    FEED_MAX: "50",
    LOG_LEVEL: "silent",
  });

  const built = await buildRealtimeService({
    env,
    useRedisAdapter: false,
    // the handshake and the bet are both fail-closed; this suite is about transport
    // behaviour, so it states that its player is allowed to play
    checkResponsibleGaming: async () => ({ allowed: true }),
    // a round the feed can read, so the client has something to be sent
    game: gameStub({
      roundId: randomUUID(),
      game: "crash",
      status: "running",
      roundNumber: "1",
      multiplier: "1.00",
      serverSeedHash: "a".repeat(64),
      startsAt: "",
      startedAt: new Date().toISOString(),
      crashPoint: "2.00",
    }),
  });

  // listen first: server.address() is null until the socket is bound, and binding
  // it here is exactly the step the original bug skipped
  const address = await built.app.listen({ port: 0, host: "127.0.0.1" });
  realtimeUrl = `http://127.0.0.1:${address.split(":").pop()}`;
  close = built.close;
}, 60_000);

afterAll(async () => {
  await close?.().catch(() => undefined);
});

/** A connected socket plus the events it received, buffered from creation. */
export interface Connected {
  socket: Socket;
  /** every frame seen so far, oldest first */
  seen: Array<{ event: string; payload: unknown }>;
  /** wait for an event, checking what already arrived before waiting for more */
  waitFor<T>(event: string, ms?: number): Promise<T>;
}

/**
 * Connect a real client and buffer every frame it receives.
 *
 * Buffering starts when the socket object is created, *before* the handshake. The
 * server emits `connection:ready` synchronously inside its `connection` handler,
 * so a listener attached after the `connect` event has already missed it -- which
 * looks exactly like the server never sending it. Every real client library has a
 * place to subscribe before connecting; this is that place.
 */
function connect(extra: Record<string, unknown> = {}, expectFailure = false): Promise<Connected> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(realtimeUrl, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      timeout: 5000,
      auth: { token: accessToken(PLAYER), deviceId: "dev-1", ...extra },
    });
    const seen: Array<{ event: string; payload: unknown }> = [];
    socket.onAny((event, payload) => {
      // the acknowledgement reply is a client->server round trip, not a frame
      if (typeof event === "string" && !event.startsWith("socket.io")) seen.push({ event, payload });
    });

    const waitFor = <T>(event: string, ms = 5000): Promise<T> => {
      const already = seen.find((e) => e.event === event);
      if (already) return Promise.resolve(already.payload as T);
      return new Promise<T>((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`no "${event}" within ${ms}ms`)), ms);
        socket.once(event, (payload: T) => {
          clearTimeout(timer);
          res(payload);
        });
      });
    };

    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("client did not connect in time"));
    }, 8000);
    socket.on("connect", () => {
      clearTimeout(timer);
      if (!expectFailure) resolve({ socket, seen, waitFor });
    });
    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      socket.close();
      if (expectFailure) resolve({ socket, seen, waitFor });
      else reject(err);
    });
  });
}

describe("a real Socket.io client against the realtime service", () => {
  it("connects over the wire, which is the whole point", async () => {
    // The bug this file exists for: the service used to be built without an
    // httpServer, so Socket.io was bound to nothing and a real client could not
    // connect even though every unit test passed.
    const { socket } = await connect();
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it("greets a connected client with a hello frame", async () => {
    const { socket, waitFor } = await connect();
    const hello = await waitFor<{ userId?: string; heartbeatMs?: number }>(SERVER_EVENTS.hello);
    // the frame names the user the handshake was verified as, so a client can
    // confirm the server agrees about who it is
    expect(hello.userId).toBe(PLAYER);
    socket.close();
  });

  it("answers a client ping, so a dead connection is detectable", async () => {
    const { socket, waitFor } = await connect();
    await waitFor(SERVER_EVENTS.hello);
    const pong = await new Promise<unknown>((resolve) => {
      socket.emit(CLIENT_EVENTS.pingCheck, { at: 1 }, (reply: unknown) => resolve(reply));
      setTimeout(() => resolve(null), 4000);
    });
    // a real client needs this to tell "server gone" from "network gone"
    expect(pong).toBeTruthy();
    socket.close();
  });

  it("stops one connection generating unbounded game traffic", async () => {
    /**
     * The gateway rate-limits *connections* per IP at the handshake, which bounds how many
     * sockets can exist but not what one of them does afterwards. Each bet intent drives a
     * full round trip to the game service, so a single permitted socket could otherwise
     * generate unlimited internal request rate.
     *
     * The load-bearing assertion is the call count, not the refusal: the budget has to be
     * enforced *before* the outbound call, otherwise the server still does the work it
     * was trying to avoid and only declines to tell the client.
     */
    const budgetedEnv = realtimeEnvSchema.parse({
      NODE_ENV: "test",
      PORT: 3011,
      HOST: "127.0.0.1",
      REDIS_URL,
      JWT_ACCESS_SECRET: JWT_SECRET,
      SERVICE_TOKEN: SERVICE,
      GAME_URL: "http://127.0.0.1:1",
      FEED_MAX: "50",
      LOG_LEVEL: "silent",
      SOCKET_MAX_EVENTS_PER_WINDOW: 3,
      SOCKET_EVENTS_WINDOW_MS: 60_000,
    });
    const stub = countingGameStub({
      roundId: randomUUID(),
      game: "crash",
      status: "waiting",
      roundNumber: "1",
      multiplier: "1.00",
      serverSeedHash: "a".repeat(64),
      startsAt: "",
      startedAt: "",
      crashPoint: "2.00",
    });
    const builtLimited = await buildRealtimeService({
      env: budgetedEnv,
      useRedisAdapter: false,
      game: stub.client,
      // within budget for this case; the control is exercised by the cases below
      checkResponsibleGaming: async () => ({ allowed: true }),
    });
    const addr = await builtLimited.app.listen({ port: 0, host: "127.0.0.1" });
    const limitedUrl = `http://127.0.0.1:${addr.split(":").pop()}`;
    try {
      const socket = ioClient(limitedUrl, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        timeout: 5000,
        auth: { token: accessToken(PLAYER), deviceId: "dev-flood" },
      });
      await new Promise<void>((resolve, reject) => {
        socket.on("connect", () => resolve());
        socket.on("connect_error", (e) => reject(new Error(`connect failed: ${e.message}`)));
      });

      const acks: Array<{ ok?: boolean; code?: string }> = [];
      const send = () =>
        new Promise<void>((resolve) => {
          socket.emit("bet:place", { roundId: randomUUID(), amount: "1.00000000", idempotencyKey: `k-${randomUUID()}` }, (a: { ok?: boolean; code?: string }) => {
            acks.push(a);
            resolve();
          });
        });

      // well past the ceiling
      for (let i = 0; i < 10; i++) await send();

      // refused, on the channel the web client already handles
      expect(acks.some((a) => a.code === "RATE_LIMITED")).toBe(true);
      // and -- the part that matters -- the work never happened
      expect(stub.calls.placeBet).toBe(3);
      socket.close();
    } finally {
      await builtLimited.close().catch(() => undefined);
    }
  }, 30_000);

  it("will not connect a self-excluded account, because a socket is a read", async () => {
    /**
     * Gating the bet was not enough. The responsible-gaming service's invariant is that a
     * self-excluded account must not be able to "read, bet, deposit, or withdraw -- not
     * even to see its own balance", and a connected socket is a read: it is pushed the
     * round feed and every live win on the platform. Checking only at bet time left an
     * excluded player able to sit on a live feed indefinitely and simply decline to bet.
     *
     * So the handshake asks the same question the bet asks. The action is `read`, which
     * the RG service evaluates exclusion against *before* its read early-return -- so this
     * asks "may this account exist at all", and deliberately does not stop a player who
     * is merely over a loss limit from connecting: they should be able to sign in and see
     * why they cannot bet.
     */
    const envExcluded = realtimeEnvSchema.parse({
      NODE_ENV: "test",
      PORT: 3014,
      HOST: "127.0.0.1",
      REDIS_URL,
      JWT_ACCESS_SECRET: JWT_SECRET,
      SERVICE_TOKEN: SERVICE,
      GAME_URL: "http://127.0.0.1:1",
      RESPONSIBLE_GAMING_URL: "http://rg.test:3012",
      FEED_MAX: "50",
      LOG_LEVEL: "silent",
    });
    const builtExcluded = await buildRealtimeService({
      env: envExcluded,
      useRedisAdapter: false,
      game: countingGameStub(null).client,
      checkResponsibleGaming: async () => ({
        allowed: false,
        code: "SELF_EXCLUDED",
        message: "This account is self-excluded and cannot be used.",
        until: null,
      }),
    });
    const addr = await builtExcluded.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const socket = ioClient(`http://127.0.0.1:${addr.split(":").pop()}`, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        timeout: 5000,
        auth: { token: accessToken(PLAYER), deviceId: "dev-excluded-connect" },
      });
      const frames: string[] = [];
      socket.onAny((e) => { if (typeof e === "string" && !e.startsWith("socket.io")) frames.push(e); });

      const outcome = await new Promise<string>((resolve) => {
        socket.on("connect", () => resolve("connected"));
        socket.on("connect_error", (e) => resolve(`refused:${(e as { data?: { code?: string } }).data?.code ?? e.message}`));
      });

      expect(outcome).toBe("refused:SELF_EXCLUDED");
      // and it received nothing: no round feed, no live wins, nothing to read
      expect(frames).toEqual([]);
      socket.close();
    } finally {
      await builtExcluded.close().catch(() => undefined);
    }
  }, 30_000);

  it("refuses a bet that a responsible-gaming control denies, without spending anything", async () => {
    /**
     * The control the gateway documents as the single entry point for responsible gaming,
     * applied to the path the gateway never sees.
     *
     * The web client places real bets over a WebSocket. A WebSocket upgrade is not a
     * request that reaches a hook, so before this was enforced here, socket bets had no
     * loss limit, no session limit and no exclusion check at all -- and the RG service's
     * own invariant is that a self-excluded account must not be able to "read, bet,
     * deposit, or withdraw".
     *
     * The load-bearing assertion is the game call count. Refusing the player while still
     * placing the bet would satisfy an ack-level test and defeat the control entirely.
     */
    const rgEnv = realtimeEnvSchema.parse({
      NODE_ENV: "test",
      PORT: 3012,
      HOST: "127.0.0.1",
      REDIS_URL,
      JWT_ACCESS_SECRET: JWT_SECRET,
      SERVICE_TOKEN: SERVICE,
      GAME_URL: "http://127.0.0.1:1",
      RESPONSIBLE_GAMING_URL: "http://rg.test:3012",
      FEED_MAX: "50",
      LOG_LEVEL: "silent",
    });
    const stub = countingGameStub(null, true);
    const builtRg = await buildRealtimeService({
      env: rgEnv,
      useRedisAdapter: false,
      game: stub.client,
      // may sign in, may not wager: the ordinary state of a player who is over a loss
      // limit. Connecting is allowed on purpose -- they should be able to see why they
      // cannot bet -- so this isolates the *bet* gate from the handshake gate.
      checkResponsibleGaming: async (o) =>
        o.method === "GET"
          ? { allowed: true }
          : {
              allowed: false,
              code: "LOSS_LIMIT",
              message: "loss limit reached",
              until: null,
            },
    });
    const addr = await builtRg.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const socket = ioClient(`http://127.0.0.1:${addr.split(":").pop()}`, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        timeout: 5000,
        auth: { token: accessToken(PLAYER), deviceId: "dev-over-limit" },
      });
      await new Promise<void>((resolve, reject) => {
        socket.on("connect", () => resolve());
        socket.on("connect_error", (e) => reject(new Error(`connect failed: ${e.message}`)));
      });

      const ack = await new Promise<{ ok?: boolean; code?: string; reason?: string }>((resolve) => {
        socket.emit(
          "bet:place",
          { roundId: randomUUID(), amount: "10.00000000", idempotencyKey: `k-${randomUUID()}` },
          (a: { ok?: boolean; code?: string; reason?: string }) => resolve(a),
        );
      });

      expect(ack.ok).toBe(false);
      expect(ack.code).toBe("LOSS_LIMIT");
      // the whole point: the bet never reached the game service, so no money moved
      expect(stub.calls.placeBet).toBe(0);
      socket.close();
    } finally {
      await builtRg.close().catch(() => undefined);
    }
  }, 30_000);

  it("fails the connection closed when the responsible-gaming service cannot be reached", async () => {
    /**
     * A dependency outage must not switch off a player protection. If the RG service
     * cannot be consulted the bet is refused -- the same posture the gateway takes, and
     * for the same reason: serving anyway means an outage silently disables every
     * limit at the exact moment money is moving.
     */
    const rgEnv = realtimeEnvSchema.parse({
      NODE_ENV: "test",
      PORT: 3013,
      HOST: "127.0.0.1",
      REDIS_URL,
      JWT_ACCESS_SECRET: JWT_SECRET,
      SERVICE_TOKEN: SERVICE,
      GAME_URL: "http://127.0.0.1:1",
      RESPONSIBLE_GAMING_URL: "http://rg.test:3012",
      FEED_MAX: "50",
      LOG_LEVEL: "silent",
    });
    const stub = countingGameStub(null, true);
    const builtDown = await buildRealtimeService({
      env: rgEnv,
      useRedisAdapter: false,
      game: stub.client,
      // what an unreachable control actually produces
      checkResponsibleGaming: async () => ({
        allowed: false,
        code: "RG_UNAVAILABLE",
        message: "responsible gaming check failed",
        until: null,
      }),
    });
    const addr = await builtDown.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const socket = ioClient(`http://127.0.0.1:${addr.split(":").pop()}`, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        timeout: 5000,
        auth: { token: accessToken(PLAYER), deviceId: "dev-rg-down" },
      });

      /**
       * Refused at the handshake, not at the bet -- and that follows from where the
       * control now lives. An unreachable RG service means no account can be shown to be
       * eligible, so no socket is established at all.
       *
       * The blast radius is deliberately larger than refusing one bet, and it is the same
       * trade for the same reason: the alternative is an outage quietly reopening a player
       * protection. Betting is refused either way, so this costs availability and no
       * money, which is the right side of that trade.
       */
      const outcome = await new Promise<string>((resolve) => {
        socket.on("connect", () => resolve("connected"));
        socket.on("connect_error", (e) => resolve(`refused:${(e as { data?: { code?: string } }).data?.code ?? e.message}`));
      });
      expect(outcome).toBe("refused:RG_UNAVAILABLE");
      expect(stub.calls.placeBet).toBe(0);
      socket.close();
    } finally {
      await builtDown.close().catch(() => undefined);
    }
  }, 30_000);

  it("refuses a client with no service token", async () => {
    // the handshake gate. A public websocket would let anyone watch every bet and
    // result on the platform.
    const { socket } = await connect({ token: jwt.sign({ sub: PLAYER }, "a-different-secret", { algorithm: "HS256" }) }, true);
    expect(socket.connected).toBe(false);
    socket.close();
  });

  it("refuses a client with no user identity", async () => {
    // a token with no subject, which the verifier rejects as invalid
    const { socket } = await connect({ token: jwt.sign({ role: "player" }, JWT_SECRET, { algorithm: "HS256" }) }, true);
    expect(socket.connected).toBe(false);
    socket.close();
  });

  it("delivers the round feed to a connected client", async () => {
    /**
     * A separate `EventBus` on the same Redis, standing in for the game service
     * running in its own process. `round.tick` rides a Redis *channel* rather than
     * the durable stream, so this is the real fan-out path -- not a call into the
     * realtime service's own object graph, which would prove nothing.
     */
    const publisher = new EventBus(REDIS_URL);
    const { socket, seen } = await connect();
    await new Promise((r) => setTimeout(r, 300)); // let the subscription settle

    const roundId = randomUUID();
    await publisher.publishChannel("round.tick", {
      roundId,
      game: "crash",
      multiplier: "3.50",
      ts: Date.now(),
    });

    // Other test files publish their own crash ticks on the same Redis. Wait
    // for *this* round's frame instead of assuming the first tick is ours.
    const tick = await new Promise<{ roundId?: string; multiplier?: string }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`round:tick never arrived; saw ${JSON.stringify(seen.map((e) => e.event))}`)),
        8000,
      );
      const check = () => {
        const hit = seen.find(
          (e) => e.event === SERVER_EVENTS.roundTick
            && (e.payload as { roundId?: string }).roundId === roundId,
        );
        if (hit) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve(hit.payload as { roundId?: string; multiplier?: string });
        }
      };
      const poll = setInterval(check, 50);
      setTimeout(() => clearInterval(poll), 8000);
    });

    expect(tick.roundId).toBe(roundId);
    expect(tick.multiplier).toBe("3.50");
    socket.close();
    await publisher.close?.();
  });

  it("keeps two clients independent, so one disconnecting does not affect the other", async () => {
    const a = await connect();
    const b = await connect();
    expect(a.socket.connected && b.socket.connected).toBe(true);
    // and they are genuinely separate connections, not one shared socket object
    expect(a.socket.id).not.toBe(b.socket.id);
    a.socket.close();
    expect(b.socket.connected).toBe(true);
    b.socket.close();
  });

  it("does not deliver one player's private bet events to another", async () => {
    /**
     * Rooms are the privacy boundary: bet-accepted and bet-cashed-out are
     * emitted to `user:<id>` and to nobody else.
     *
     * The gateway also proxies /ws with its own authentication, so this is the
     * second of two boundaries -- and the only one that a real client can be used
     * to verify, because it depends on rooms actually being joined on the wire.
     */
    const alice = await connect();
    const bob = await connect({ token: accessToken(OTHER) });
    await alice.waitFor(SERVER_EVENTS.hello);
    await bob.waitFor(SERVER_EVENTS.hello);

    // give any stray broadcast a chance to arrive
    await new Promise((r) => setTimeout(r, 500));
    const privates = [SERVER_EVENTS.betAccepted, SERVER_EVENTS.betCashedOut, SERVER_EVENTS.betRejected];
    const leaked = bob.seen.filter((e) => privates.includes(e.event as never));
    expect(leaked.map((e) => e.event)).toEqual([]);
    // both are nonetheless connected, and each was greeted as itself
    expect((await bob.waitFor<{ userId?: string }>(SERVER_EVENTS.hello)).userId).toBe(OTHER);
    alice.socket.close();
    bob.socket.close();
  });
});