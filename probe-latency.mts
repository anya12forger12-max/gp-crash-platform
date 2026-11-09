/**
 * Throwaway probe: how long does a durable-stream envelope take to come back
 * out of the realtime service's consumer pump and onto a socket?
 *
 * Publishes one event per stream position (first, middle, last in the
 * subscribe list) and measures wall-clock arrival. Deleted after use.
 */
import { io as ioClient } from "socket.io-client";
import jwt from "jsonwebtoken";
import { EventBus } from "./packages/event-bus/src/index.js";
import { buildRealtimeService } from "./services/realtime/src/app.js";
import { realtimeEnvSchema } from "./services/realtime/src/env.js";
import { SERVER_EVENTS, CLIENT_EVENTS } from "./services/realtime/src/realtime.js";

const REDIS_URL = "redis://localhost:56380";
const JWT_SECRET = "probe-secret-0123456789";
const TABLE = `table-${Date.now()}`;

const env = realtimeEnvSchema.parse({
  NODE_ENV: "test",
  REDIS_URL,
  JWT_ACCESS_SECRET: JWT_SECRET,
  SERVICE_TOKEN: "probe-service-token-0123456789",
  GAME_URL: "http://127.0.0.1:1",
  FEED_MAX: "50",
  LOG_LEVEL: "silent",
});

const built = await buildRealtimeService({
  env,
  useRedisAdapter: false,
  checkResponsibleGaming: async () => ({ allowed: true }),
  game: { currentRound: async () => null } as never,
});
const addr = await built.app.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${addr.split(":").pop()}`;

const token = jwt.sign({ type: "access", role: "player", deviceId: "d" }, JWT_SECRET, {
  algorithm: "HS256", subject: "probe-user", issuer: "gp-auth", expiresIn: "15m",
});
const socket = ioClient(url, { transports: ["websocket"], forceNew: true, reconnection: false, auth: { token, deviceId: "d" } });
await new Promise<void>((res, rej) => {
  socket.on("connect", () => res());
  socket.on("connect_error", rej);
  setTimeout(() => rej(new Error("connect timeout")), 8000);
});
await new Promise<void>((res) => {
  const t = setTimeout(() => res(), 5000);
  socket.once(SERVER_EVENTS.hello, () => { clearTimeout(t); res(); });
});
socket.emit(CLIENT_EVENTS.pokerJoin, { tableId: TABLE }, () => undefined);
await new Promise((r) => setTimeout(r, 200));

const publisher = new EventBus(REDIS_URL);
const arrivals: Record<string, number> = {};
const t0 = Date.now();
for (const [label, handler] of [
  ["poker:table (position 7/8)", (p: { round?: number }) => { if (p.round === 1) arrivals[label] = Date.now() - t0; }],
  ["poker:hand (position 8/8)", (p: { view?: { round?: number } }) => { if (p.view?.round === 2) arrivals[label] = Date.now() - t0; }],
  ["poker:table round 3 (again)", (p: { round?: number }) => { if (p.round === 3) arrivals[label] = Date.now() - t0; }],
] as Array<[string, (p: never) => void]>) {
  socket.on(SERVER_EVENTS.pokerTable, handler as never);
  socket.on(SERVER_EVENTS.pokerHand, handler as never);
}

await new Promise((r) => setTimeout(r, 500)); // subscription settle
console.log("publishing poker.table round 1 at t=0 (t0 set just before)");
await publisher.publish("poker.table", { tableId: TABLE, view: { round: 1 } });
await new Promise((r) => setTimeout(r, 8000));
console.log("publishing poker.hand round 2 at", Date.now() - t0, "ms");
await publisher.publish("poker.hand", { tableId: TABLE, userId: "probe-user", view: { round: 2 } });
await new Promise((r) => setTimeout(r, 12000));
console.log("publishing poker.table round 3 at", Date.now() - t0, "ms");
await publisher.publish("poker.table", { tableId: TABLE, view: { round: 3 } });
await new Promise((r) => setTimeout(r, 25000));

console.log("arrivals (ms from t0):", JSON.stringify(arrivals, null, 2));
socket.close();
await publisher.close().catch(() => undefined);
await built.close().catch(() => undefined);
process.exit(0);
