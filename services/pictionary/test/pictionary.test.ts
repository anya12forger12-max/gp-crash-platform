import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildPictionaryService } from "../src/app.js";
import { endRound, getRound, submitGuess } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createRound: vi.fn(async (_p: unknown, input: Record<string, unknown>) => ({
    id: "round-1", session_id: input.session_id, word: input.word, drawer_id: input.drawer_id,
    status: "drawing", started_at: new Date(0).toISOString(), ended_at: null, winner_id: null,
  })),
  getRound: vi.fn(),
  endRound: vi.fn(async () => undefined),
  submitGuess: vi.fn(async (_p: unknown, input: Record<string, unknown>) => input),
  getGuessesForRound: vi.fn(async () => []),
  getRandomWord: vi.fn(async () => ({ id: "w1", word: "rocket", difficulty: "easy", category: "thing" })),
}));

const SECRET = "test-access-secret-0123456789";
const ROUND = "88888888-8888-4888-8888-888888888888";
const DRAWER = "11111111-1111-4111-8111-111111111111";
const GUESSER = "22222222-2222-4222-8222-222222222222";
const env = {
  DATABASE_URL: "postgres://localhost/gp", REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET, CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
} as never;
const tokenFor = (userId: string) => mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);
const row = (status: "drawing" | "ended" = "drawing") => ({
  id: ROUND, session_id: ROUND, word: "rocket", drawer_id: DRAWER, status,
  started_at: new Date(0).toISOString(), ended_at: status === "ended" ? new Date(1).toISOString() : null,
  winner_id: status === "ended" ? GUESSER : null,
});

describe("pictionary hidden word", () => {
  let app: FastifyInstance;
  let current: ReturnType<typeof row>;

  beforeEach(async () => {
    vi.clearAllMocks();
    current = row();
    vi.mocked(getRound).mockImplementation(async () => ({ ...current }));
    vi.mocked(endRound).mockImplementation(async () => { current = row("ended"); });
    app = await buildPictionaryService(env);
  });
  afterEach(async () => app.close());

  it("shows the word to the drawer but never to a guesser while the round is live", async () => {
    const created = await app.inject({
      method: "POST", url: "/v1/pictionary/rounds",
      headers: { authorization: `Bearer ${tokenFor(DRAWER)}` },
      payload: { session_id: ROUND, drawer_id: GUESSER },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().round).toMatchObject({ drawer_id: DRAWER, word: "rocket" });

    const drawerRead = await app.inject({
      method: "GET", url: `/v1/pictionary/rounds/${ROUND}`,
      headers: { authorization: `Bearer ${tokenFor(DRAWER)}` },
    });
    expect(drawerRead.json().round.word).toBe("rocket");

    const guesserRead = await app.inject({
      method: "GET", url: `/v1/pictionary/rounds/${ROUND}`,
      headers: { authorization: `Bearer ${tokenFor(GUESSER)}` },
    });
    expect(guesserRead.statusCode).toBe(200);
    expect(guesserRead.json().round).not.toHaveProperty("word");
  });

  it("does not reveal the word on a wrong guess, but does after the winning guess ends the round", async () => {
    const wrong = await app.inject({
      method: "POST", url: `/v1/pictionary/rounds/${ROUND}/guess`,
      headers: { authorization: `Bearer ${tokenFor(GUESSER)}` },
      payload: { round_id: ROUND, guess: "banana" },
    });
    expect(wrong.statusCode).toBe(200);
    expect(wrong.json()).toMatchObject({ correct: false });
    expect(wrong.json()).not.toHaveProperty("word");
    expect(submitGuess).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ user_id: GUESSER }));

    const right = await app.inject({
      method: "POST", url: `/v1/pictionary/rounds/${ROUND}/guess`,
      headers: { authorization: `Bearer ${tokenFor(GUESSER)}` },
      payload: { round_id: ROUND, guess: "ROCKET" },
    });
    expect(right.json()).toMatchObject({ correct: true, word: "rocket" });
    expect(endRound).toHaveBeenCalledTimes(1);

    const after = await app.inject({
      method: "GET", url: `/v1/pictionary/rounds/${ROUND}`,
      headers: { authorization: `Bearer ${tokenFor(GUESSER)}` },
    });
    expect(after.json().round.word).toBe("rocket");
  });

  it("rejects a refresh token", async () => {
    const refresh = jwt.sign({ type: "refresh" }, SECRET, {
      algorithm: "HS256", subject: GUESSER, issuer: "gp-auth", expiresIn: 900,
    });
    const res = await app.inject({
      method: "GET", url: `/v1/pictionary/rounds/${ROUND}`,
      headers: { authorization: `Bearer ${refresh}` },
    });
    expect(res.statusCode).toBe(401);
  });
});
