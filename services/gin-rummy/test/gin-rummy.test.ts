import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildGinRummyService } from "../src/app.js";
import { createGame, getGame, setGameStatus } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createGame: vi.fn(async (_p: unknown, input: Record<string, unknown>) => input),
  getGame: vi.fn(),
  joinGame: vi.fn(async (_p: unknown, id: string, player2Id: string) => ({
    id, session_id: id, player1_id: "player-1", player2_id: player2Id,
    player1_hand: [1, 2], player2_hand: [3, 4], discard_pile: [], stock_pile: [],
    status: "active", current_turn: player2Id, winner_id: null,
    created_at: new Date(0).toISOString(), ended_at: null,
  })),
  setGameStatus: vi.fn(async () => undefined),
}));

const SECRET = "test-access-secret-0123456789";
const GAME = "66666666-6666-4666-8666-666666666666";
const HOST = "11111111-1111-4111-8111-111111111111";
const GUEST = "22222222-2222-4222-8222-222222222222";
const OUTSIDER = "77777777-7777-4777-8777-777777777777";
const env = {
  DATABASE_URL: "postgres://localhost/gp", REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET, CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
} as never;
const tokenFor = (userId: string) => mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);
const gameRow = () => ({
  id: GAME, session_id: GAME, player1_id: HOST, player2_id: GUEST,
  player1_hand: [1, 2, 3], player2_hand: [4, 5, 6], discard_pile: [7], stock_pile: [],
  status: "active", current_turn: GUEST, winner_id: null,
  created_at: new Date(0).toISOString(), ended_at: null,
});

describe("gin-rummy identity, authorization and hand privacy", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(getGame).mockResolvedValue(gameRow());
    app = await buildGinRummyService(env);
  });
  afterEach(async () => app.close());

  it("seats the verified sub as player one", async () => {
    const res = await app.inject({
      method: "POST", url: "/v1/gin-rummy/games",
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { session_id: GAME, player1_id: OUTSIDER },
    });
    expect(res.statusCode).toBe(201);
    expect(createGame).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ player1_id: HOST }));
  });

  it("redacts the opponent's concealed hand from every response", async () => {
    const asHost = await app.inject({
      method: "GET", url: `/v1/gin-rummy/games/${GAME}`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
    });
    expect(asHost.statusCode).toBe(200);
    expect(asHost.json().game).toMatchObject({ player1_hand: [1, 2, 3], player2_hand: [] });

    const asGuest = await app.inject({
      method: "GET", url: `/v1/gin-rummy/games/${GAME}`,
      headers: { authorization: `Bearer ${tokenFor(GUEST)}` },
    });
    expect(asGuest.json().game).toMatchObject({ player1_hand: [], player2_hand: [4, 5, 6] });

    const asOutsider = await app.inject({
      method: "GET", url: `/v1/gin-rummy/games/${GAME}`,
      headers: { authorization: `Bearer ${tokenFor(OUTSIDER)}` },
    });
    expect(asOutsider.json().game).toMatchObject({ player1_hand: [], player2_hand: [] });
  });

  it("refuses an outsider ending the game and a winner who is not a participant", async () => {
    const denied = await app.inject({
      method: "POST", url: `/v1/gin-rummy/games/${GAME}/end`,
      headers: { authorization: `Bearer ${tokenFor(OUTSIDER)}` },
      payload: { winner_id: HOST },
    });
    expect(denied.statusCode).toBe(403);

    const forged = await app.inject({
      method: "POST", url: `/v1/gin-rummy/games/${GAME}/end`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { winner_id: OUTSIDER },
    });
    expect(forged.statusCode).toBe(422);
    expect(setGameStatus).not.toHaveBeenCalled();

    const allowed = await app.inject({
      method: "POST", url: `/v1/gin-rummy/games/${GAME}/end`,
      headers: { authorization: `Bearer ${tokenFor(HOST)}` },
      payload: { winner_id: GUEST },
    });
    expect(allowed.statusCode).toBe(200);
    expect(setGameStatus).toHaveBeenCalledWith(expect.anything(), GAME, "ended", GUEST);
  });
});
