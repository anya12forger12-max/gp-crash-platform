import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { io as ioClient, type Socket } from "socket.io-client";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import jwt from "jsonwebtoken";

import { buildRealtimeService } from "../../services/realtime/src/app.js";
import { SERVER_EVENTS, CLIENT_EVENTS } from "../../services/realtime/src/realtime.js";
import { EventBus } from "../../packages/event-bus/src/index.js";
import { realtimeEnvSchema } from "../../services/realtime/src/env.js";
import type { PokerTableSnapshot } from "../../packages/shared-types/src/index.js";

/**
 * The poker table's rooms, proven over the wire against a real Redis.
 *
 * The unit suite routes these frames through a fake bus whose handler is
 * called directly, which pins the routing logic but cannot see the step that
 * actually breaks in production: the *subscription list*. The service
 * subscribes to an explicit array of stream names, and a `poker.table` missing
 * from that array means the game service publishes into Redis, the consumer
 * group never reads it, and the table on every player's screen simply freezes
 * -- while every unit test stays green, because the fake injected the envelope
 * past the subscription entirely. The same applies to room membership: an ack
 * proves the handler ran, not that the production Socket.io server put this
 * socket in the room the emit addresses.
 *
 * So: a separate EventBus standing in for the game service in its own process,
 * XADD onto the real stream, real consumer group, real Socket.io frames.
 * Privacy assertions go the same way -- `poker.hand` carries hole cards, and
 * "the co-seat received nothing" is only meaningful when the delivery path is
 * the real one.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const SERVICE = "integration-service-token-0123456789";
const JWT_SECRET = "integration-poker-socket-jwt-0123456789";

/** The same secret auth mints with and realtime verifies the handshake against. */
const accessToken = (sub: string): string =>
  jwt.sign({ type: "access", role: "player", deviceId: "dev-1", sid: sub }, JWT_SECRET, {
    algorithm: "HS256", subject: sub, issuer: "gp-auth", expiresIn: "15m",
  });

const SEAT_A = "aaaaaaaa-1111-4111-8111-aaaaaaaa1111";
const SEAT_B = "bbbbbbbb-2222-4222-8222-bbbbbbbb2222";

let realtimeUrl: string;
let close: () => Promise<void>;
let publisher: EventBus;

/** A spectator view -- every holeCards null, as the room frame must carry. */
const spectatorView = (round: number): PokerTableSnapshot => ({
  status: "playing",
  round,
  roundName: "pre_flop",
  handNo: round,
  potChips: 40,
  community: [],
  toAct: SEAT_A,
  seats: [
    { userId: SEAT_A, folded: false, posts: 20, holeCards: null },
    { userId: SEAT_B, folded: false, posts: 20, holeCards: null },
  ],
  result: null,
});

/** The seat's own view: hole cards present, which is why this frame is per-user. */
const handView = (round: number): PokerTableSnapshot => ({
  ...spectatorView(round),
  seats: [
    { userId: SEAT_A, folded: false, posts: 20, holeCards: [14, 7] },
    { userId: SEAT_B, folded: false, posts: 20, holeCards: null },
  ],
});

beforeAll(async () => {
  const sessions = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  for (const user of [SEAT_A, SEAT_B]) await sessions.set(`session:${user}`, user);
  sessions.disconnect();
  const env = realtimeEnvSchema.parse({
    NODE_ENV: "test",
    PORT: 3015,
    HOST: "127.0.0.1",
    REDIS_URL,
    JWT_ACCESS_SECRET: JWT_SECRET,
    SERVICE_TOKEN: SERVICE,
    GAME_URL: "http://127.0.0.1:1", // no round feed is published here; transport only
    FEED_MAX: "50",
    LOG_LEVEL: "silent",
  });

  const built = await buildRealtimeService({
    env,
    useRedisAdapter: false,
    // the handshake is fail-closed; this suite is about room routing
    checkResponsibleGaming: async () => ({ allowed: true }),
    game: { currentRound: async () => null } as never,
  });

  const address = await built.app.listen({ port: 0, host: "127.0.0.1" });
  realtimeUrl = `http://127.0.0.1:${address.split(":").pop()}`;
  close = built.close;

  // stands in for the game service publishing from its own process: the
  // envelope enters Redis here and must come back out of the subscription
  publisher = new EventBus(REDIS_URL);
}, 60_000);

afterAll(async () => {
  await publisher?.close().catch(() => undefined);
  await close?.().catch(() => undefined);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A connected socket plus every frame it receives, buffered from creation. */
interface Seat {
  socket: Socket;
  seen: Array<{ event: string; payload: unknown }>;
  waitFor<T>(event: string, ms?: number): Promise<T>;
}

/**
 * Connect a real client and buffer its frames.
 *
 * Buffering starts before the handshake: the server emits its greeting inside
 * the connection handler, so a listener attached after `connect` has already
 * missed it (see realtime-socket.test.ts for that class of bug).
 */
async function connect(sub: string): Promise<Seat> {
  const socket = ioClient(realtimeUrl, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    timeout: 5000,
    auth: { token: accessToken(sub), deviceId: "dev-1" },
  });
  const seen: Array<{ event: string; payload: unknown }> = [];
  socket.onAny((event, payload) => {
    if (typeof event === "string" && !event.startsWith("socket.io")) seen.push({ event, payload });
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("client did not connect in time")), 8000);
    socket.on("connect", () => { clearTimeout(timer); resolve(); });
    socket.on("connect_error", (e) => { clearTimeout(timer); reject(new Error(`connect failed: ${e.message}`)); });
  });

  const waitFor = <T>(event: string, ms = 8000): Promise<T> => {
    const already = seen.find((e) => e.event === event);
    if (already) return Promise.resolve(already.payload as T);
    return new Promise<T>((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`no "${event}" within ${ms}ms`)), ms);
      socket.once(event, (payload: T) => { clearTimeout(timer); res(payload); });
    });
  };

  // the greeting also proves the connection handler finished, so the socket is
  // already in its user room before any assertion about that room
  await waitFor(SERVER_EVENTS.hello);
  return { socket, seen, waitFor };
}

const join = (seat: Seat, tableId: string): Promise<{ ok: boolean; reason?: string; code?: string }> =>
  new Promise((resolve) => seat.socket.emit(CLIENT_EVENTS.pokerJoin, { tableId }, resolve));

/** Poll the buffered frames until one matches, so delivery latency is never asserted. */
function sawMatching<T>(seat: Seat, event: string, match: (p: T) => boolean, ms = 5000): Promise<T> {
  const already = seat.seen.find((e) => e.event === event && match(e.payload as T));
  if (already) return Promise.resolve(already.payload as T);
  return new Promise<T>((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const hit = seat.seen.find((e) => e.event === event && match(e.payload as T));
      if (hit) { clearInterval(poll); resolve(hit.payload as T); }
      else if (Date.now() - started > ms) {
        clearInterval(poll);
        reject(new Error(`no matching "${event}" within ${ms}ms; saw ${JSON.stringify(seat.seen.map((e) => e.event))}`));
      }
    }, 50);
  });
}

describe("the poker table rooms on a real socket and a real Redis", () => {
  it("delivers a published table frame only to sockets that followed that table", async () => {
    /**
     * The subscription list is the load-bearing part. The game service XADDs
     * `events:poker.table` from another process; if the consumer group never
     * reads that stream, the frame dies in Redis and every screen freezes --
     * a failure mode a fake bus cannot express, because it hands the handler
     * the envelope directly.
     */
    const tableId = `table-${randomUUID()}`;
    const follower = await connect(SEAT_A);
    const bystander = await connect(SEAT_B); // connected, but never asked for this table

    expect((await join(follower, tableId)).ok).toBe(true);

    const view = spectatorView(1);
    await publisher.publish("poker.table", { tableId, view });

    const got = await sawMatching<PokerTableSnapshot>(follower, SERVER_EVENTS.pokerTable, (p) => p.round === 1);
    expect(got).toEqual(view);

    // let any misrouted frame arrive, then check the bystander is clean
    await sleep(600);
    const leaked = bystander.seen.filter((e) => e.event === SERVER_EVENTS.pokerTable);
    expect(leaked).toEqual([]);

    follower.socket.close();
    bystander.socket.close();
  });

  it("delivers the hand frame to the owning seat and never to a co-seat in the same room", async () => {
    /**
     * `poker.hand` is the only frame that carries hole cards. Both sockets sit
     * in the *same table room* here, so a room-addressed emit -- the obvious
     * implementation -- would hand one player the other's cards to every
     * watcher. The address must be `user:{id}`, and the wire is the only place
     * that assertion has teeth: unit tests can only check which string was
     * passed to io.to().
     */
    const tableId = `table-${randomUUID()}`;
    const owner = await connect(SEAT_A);
    const coSeat = await connect(SEAT_B);

    expect((await join(owner, tableId)).ok).toBe(true);
    expect((await join(coSeat, tableId)).ok).toBe(true);

    const view = handView(2);
    await publisher.publish("poker.hand", { tableId, userId: SEAT_A, view });

    const got = await sawMatching<{ tableId: string; view: PokerTableSnapshot }>(
      owner,
      SERVER_EVENTS.pokerHand,
      (p) => p.tableId === tableId,
    );
    expect(got.view).toEqual(view);
    expect(got.view.seats[0]?.holeCards).toEqual([14, 7]);

    await sleep(600);
    const leaked = coSeat.seen.filter((e) => e.event === SERVER_EVENTS.pokerHand);
    expect(leaked).toEqual([]);

    owner.socket.close();
    coSeat.socket.close();
  });

  it("stops delivering for a table once the screen has moved to another", async () => {
    // the product follows one table (the table is a singleton), so a socket
    // that keeps receiving for an id it left has accumulated a stale room
    const oldTable = `table-${randomUUID()}`;
    const newTable = `table-${randomUUID()}`;
    const seat = await connect(SEAT_A);

    expect((await join(seat, oldTable)).ok).toBe(true);
    expect((await join(seat, newTable)).ok).toBe(true);

    // the room leave is async server-side; wait for the *new* room to be
    // provably live first, which also orders the two publishes correctly
    const newView = spectatorView(3);
    await publisher.publish("poker.table", { tableId: newTable, view: newView });
    await sawMatching<PokerTableSnapshot>(seat, SERVER_EVENTS.pokerTable, (p) => p.round === 3);

    const oldView = spectatorView(4);
    await publisher.publish("poker.table", { tableId: oldTable, view: oldView });
    await sleep(600);

    const stale = seat.seen.filter(
      (e) => e.event === SERVER_EVENTS.pokerTable && (e.payload as PokerTableSnapshot).round === 4,
    );
    expect(stale).toEqual([]);

    seat.socket.close();
  });

  it("refuses an invalid table id on the wire, on the channel the client handles", async () => {
    const seat = await connect(SEAT_A);
    const empty = await join(seat, "");
    expect(empty.ok).toBe(false);
    expect(empty.code).toBe("VALIDATION_ERROR");
    const oversized = await join(seat, "x".repeat(65));
    expect(oversized.ok).toBe(false);
    expect(oversized.code).toBe("VALIDATION_ERROR");
    seat.socket.close();
  });
});
