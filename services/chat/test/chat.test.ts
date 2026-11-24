import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildChatService } from "../src/app.js";
import { createMessage } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createRoom: vi.fn(async (_pool: unknown, input: { name: string }) => ({ id: "room-1", name: input.name })),
  listRooms: vi.fn(async () => []),
  createMessage: vi.fn(async (_pool: unknown, input: Record<string, unknown>) => input),
  listMessages: vi.fn(async () => []),
}));

const SECRET = "test-access-secret-0123456789";
const env = {
  DATABASE_URL: "postgres://localhost/gp",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET,
  CORS_ORIGIN: "http://localhost:5173",
  LOG_LEVEL: "silent",
} as never;

const tokenFor = (userId: string) => mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);

describe("chat service player identity", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    app = await buildChatService(env);
  });
  afterEach(async () => app.close());

  it("attributes a message to the verified sub and fits the fallback username in varchar(32)", async () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const token = tokenFor(userId);
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/rooms/lobby/messages",
      headers: { authorization: `Bearer ${token}` },
      payload: { room: "lobby", content: "hello", user_id: "attacker" },
    });
    expect(res.statusCode).toBe(201);
    expect(createMessage).toHaveBeenCalledWith(
      expect.anything(),
      // The account id stays whole for authorization; the display name is
      // capped for the schema's varchar(32) username column.
      expect.objectContaining({ user_id: userId, username: userId.slice(0, 32), content: "hello" }),
    );
  });

  it("rejects a refresh token signed with the same secret", async () => {
    const refresh = jwt.sign({ type: "refresh", role: "player", deviceId: null }, SECRET, {
      algorithm: "HS256", subject: "22222222-2222-4222-8222-222222222222", issuer: "gp-auth", expiresIn: 900,
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/rooms/lobby/messages",
      headers: { authorization: `Bearer ${refresh}` },
      payload: { content: "hello" },
    });
    expect(res.statusCode).toBe(401);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("rejects a token with no sub or a foreign issuer", async () => {
    const noSub = jwt.sign({ type: "access" }, SECRET, { algorithm: "HS256", issuer: "gp-auth", expiresIn: 900 });
    const foreign = jwt.sign({ type: "access" }, SECRET, {
      algorithm: "HS256", subject: "u", issuer: "elsewhere", expiresIn: 900,
    });
    for (const token of [noSub, foreign]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/rooms/lobby/messages",
        headers: { authorization: `Bearer ${token}` },
        payload: { content: "hello" },
      });
      expect(res.statusCode).toBe(401);
    }
  });
});
