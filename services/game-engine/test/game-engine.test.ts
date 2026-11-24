import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildGameEngineService } from "../src/app.js";
import { createSession, endSession, getSession, listSessionPlayers } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createSession: vi.fn(),
  getSession: vi.fn(),
  endSession: vi.fn(async () => undefined),
  joinSession: vi.fn(async (_p: unknown, sessionId: string, userId: string) => ({
    id: "player-1", session_id: sessionId, user_id: userId, joined_at: new Date(0).toISOString(),
  })),
  listSessionPlayers: vi.fn(async () => []),
}));

const SECRET = "test-access-secret-0123456789";
const SESSION = "33333333-3333-4333-8333-333333333333";
const HOST = "11111111-1111-4111-8111-111111111111";
const GUEST = "22222222-2222-4222-8222-222222222222";
const OUTSIDER = "44444444-4444-4444-8444-444444444444";
const env = {
  DATABASE_URL: "postgres://localhost/gp", REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET, CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
} as never;
const tokenFor = (userId: string) => mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);

describe("game-engine identity and lifecycle authorization", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(createSession).mockImplementation(async (_pool, input) => ({
      id: SESSION, game_type: input.game_type, status: "waiting", host_id: input.host_id,
      created_at: new Date(0).toISOString(), ended_at: null,
    }));
    vi.mocked(getSession).mockResolvedValue({
      id: SESSION, game_type: "crash", status: "waiting", host_id: HOST,
      created_at: new Date(0).toISOString(), ended_at: null,
    });
    app = await buildGameEngineService(env);
  });
  afterEach(async () => app.close());

  it("records the host from sub, never from a caller-supplied body field", async () => {
    const res = await app.inject({
      method: "POST", url: "/v1/game/sessions",
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { game_type: "crash", host_id: OUTSIDER },
    });
    expect(res.statusCode).toBe(201);
    expect(createSession).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ host_id: HOST }));
  });

  it("refuses to end a session for a caller who is neither host nor participant", async () => {
    vi.mocked(listSessionPlayers).mockResolvedValue([{
      id: "p1", session_id: SESSION, user_id: HOST, joined_at: new Date(0).toISOString(),
    }]);
    const denied = await app.inject({
      method: "POST", url: `/v1/game/sessions/${SESSION}/end`,
      headers: { authorization: `Bearer ${tokenFor(OUTSIDER)}` },
    });
    expect(denied.statusCode).toBe(403);
    expect(endSession).not.toHaveBeenCalled();

    const allowed = await app.inject({
      method: "POST", url: `/v1/game/sessions/${SESSION}/end`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
    });
    expect(allowed.statusCode).toBe(200);
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it("lets a seated participant end the session", async () => {
    vi.mocked(listSessionPlayers).mockResolvedValue([{
      id: "p2", session_id: SESSION, user_id: GUEST, joined_at: new Date(0).toISOString(),
    }]);
    const res = await app.inject({
      method: "POST", url: `/v1/game/sessions/${SESSION}/end`,
      headers: { authorization: `Bearer ${tokenFor(GUEST)}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a refresh token even when it carries a userId claim", async () => {
    const refresh = jwt.sign({ type: "refresh", userId: HOST }, SECRET, {
      algorithm: "HS256", subject: OUTSIDER, issuer: "gp-auth", expiresIn: 900,
    });
    const res = await app.inject({
      method: "POST", url: `/v1/game/sessions/${SESSION}/end`,
      headers: { authorization: `Bearer ${refresh}` },
    });
    expect(res.statusCode).toBe(401);
  });
});
