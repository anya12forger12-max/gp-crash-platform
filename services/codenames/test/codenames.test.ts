import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildCodenamesService } from "../src/app.js";
import { createGame, getGame, setGameStatus, submitClue } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createGame: vi.fn(async (_p: unknown, input: Record<string, unknown>) => input),
  getGame: vi.fn(),
  setGameStatus: vi.fn(async () => undefined),
  submitClue: vi.fn(async (_p: unknown, input: Record<string, unknown>) => input),
  getCluesForGame: vi.fn(async () => []),
}));

const SECRET = "test-access-secret-0123456789";
const GAME = "55555555-5555-4555-8555-555555555555";
const HOST = "11111111-1111-4111-8111-111111111111";
const GUESSER = "22222222-2222-4222-8222-222222222222";
const env = {
  DATABASE_URL: "postgres://localhost/gp", REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET, CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
} as never;
const tokenFor = (userId: string) => mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);
const gameRow = (status: "setup" | "active" | "ended" = "active") => ({
  id: GAME, session_id: GAME, host_id: HOST, red_team_words: [], blue_team_words: [],
  neutral_words: [], assassin_word: "assassin", status, current_team: "red",
  created_at: new Date(0).toISOString(), ended_at: null,
});

describe("codenames identity and status authorization", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(getGame).mockResolvedValue(gameRow());
    app = await buildCodenamesService(env);
  });
  afterEach(async () => app.close());

  it("creates a game with the verified sub as host", async () => {
    const res = await app.inject({
      method: "POST", url: "/v1/codenames/games",
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { session_id: GAME, host_id: GUESSER },
    });
    expect(res.statusCode).toBe(201);
    expect(createGame).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ host_id: HOST }));
  });

  it("refuses a status change from a player who is not the host", async () => {
    const denied = await app.inject({
      method: "POST", url: `/v1/codenames/games/${GAME}/status`,
      headers: { authorization: `Bearer ${tokenFor(GUESSER)}` },
      payload: { status: "ended" },
    });
    expect(denied.statusCode).toBe(403);
    expect(setGameStatus).not.toHaveBeenCalled();

    const allowed = await app.inject({
      method: "POST", url: `/v1/codenames/games/${GAME}/status`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { status: "ended" },
    });
    expect(allowed.statusCode).toBe(200);
    expect(setGameStatus).toHaveBeenCalledTimes(1);
  });

  it("attributes a clue to the verified sub", async () => {
    const res = await app.inject({
      method: "POST", url: `/v1/codenames/games/${GAME}/clue`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { game_id: GAME, word: "platform", number: 3 },
    });
    expect(res.statusCode).toBe(200);
    expect(submitClue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ spymaster_id: HOST }));
  });

  it("rejects a refresh token signed with the same secret", async () => {
    const refresh = jwt.sign({ type: "refresh", role: "player", deviceId: null }, SECRET, {
      algorithm: "HS256", subject: HOST, issuer: "gp-auth", expiresIn: 900,
    });
    const res = await app.inject({
      method: "POST", url: `/v1/codenames/games/${GAME}/status`,
      headers: { authorization: `Bearer ${refresh}` },
      payload: { status: "ended" },
    });
    expect(res.statusCode).toBe(401);
    expect(setGameStatus).not.toHaveBeenCalled();
  });
});
