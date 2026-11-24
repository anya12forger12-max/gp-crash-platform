import { describe, it, expect, beforeEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { FastifyInstance } from "fastify";

import { mintAccessToken } from "../../auth/src/tokens.js";
import { buildLeaderboardService } from "../src/app.js";
import { signScoreEvent, type UnsignedScoreEvent } from "../src/score-event.js";
import { getLeaderboard, getUserBestScores, upsertBestScore } from "../src/db.js";

vi.mock("../src/db.js", () => ({
  getPool: vi.fn(() => ({})),
  closePool: vi.fn(async () => undefined),
  createLeaderboardEntry: vi.fn(),
  upsertBestScore: vi.fn(),
  getLeaderboard: vi.fn(async () => []),
  getUserBestScores: vi.fn(async () => []),
  getUserStats: vi.fn(async () => null),
}));

const SECRET = "test-access-secret-0123456789";
const SERVICE_TOKEN = "test-service-token-0123456789";
const USER = "11111111-1111-4111-8111-111111111111";
const env = {
  DATABASE_URL: "postgres://localhost/gp", REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET, SERVICE_TOKEN, CORS_ORIGIN: "http://localhost:5173", LOG_LEVEL: "silent",
} as never;
const tokenFor = () => mintAccessToken(SECRET, USER, "player", null, 15 * 60 * 1000);
const event = (score: number): UnsignedScoreEvent => ({
  type: "score.submitted",
  eventId: "event-1",
  user_id: USER,
  username: "player_111111",
  game_type: "crash",
  score,
  result: { game: "crash", betId: "bet-1", status: "cashed_out", score, userId: USER },
});
const submit = (app: FastifyInstance, body: Record<string, unknown>, service = true) =>
  app.inject({
    method: "POST", url: "/v1/leaderboard/scores",
    headers: service ? { "x-service-token": SERVICE_TOKEN } : { authorization: `Bearer ${tokenFor()}` },
    payload: body,
  });

describe("leaderboard trusted score ingestion", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(upsertBestScore).mockImplementation(async (_pool, input) => ({
      id: "entry-1", created_at: new Date(0).toISOString(), ...input,
    }));
    app = await buildLeaderboardService(env);
  });

  it("refuses arbitrary player-submitted scores", async () => {
    const res = await submit(app, event(1_000_000), false);
    expect(res.statusCode).toBe(401);
    expect(upsertBestScore).not.toHaveBeenCalled();
  });

  it("accepts a signed game result and keeps only the best score", async () => {
    const first = await submit(app, { ...event(4200), signature: signScoreEvent(event(4200), SERVICE_TOKEN) });
    expect(first.statusCode).toBe(201);
    expect(upsertBestScore).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ score: 4200 }));

    vi.mocked(upsertBestScore).mockResolvedValueOnce(null);
    const lower = await submit(app, { ...event(100), signature: signScoreEvent(event(100), SERVICE_TOKEN) });
    expect(lower.statusCode).toBe(200);
    expect(lower.json()).toEqual({ ok: true, updated: false });
  });

  it("rejects a signature made with the wrong secret and a score that disagrees with the result", async () => {
    const forged = await submit(app, { ...event(5000), signature: signScoreEvent(event(5000), "wrong-secret-0123456789") });
    expect(forged.statusCode).toBe(401);

    const mixed = event(5000);
    mixed.result.score = 50;
    const mismatched = await submit(app, { ...mixed, signature: signScoreEvent(mixed, SERVICE_TOKEN) });
    expect(mismatched.statusCode).toBe(422);
    expect(upsertBestScore).not.toHaveBeenCalled();
  });

  it("reads the caller's own scores from sub and rejects refresh tokens", async () => {
    const mine = await app.inject({
      method: "GET", url: "/v1/leaderboard/me",
      headers: { authorization: `Bearer ${tokenFor()}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(getUserBestScores).toHaveBeenCalledWith(expect.anything(), USER);

    const refresh = jwt.sign({ type: "refresh" }, SECRET, {
      algorithm: "HS256", subject: USER, issuer: "gp-auth", expiresIn: 900,
    });
    const denied = await app.inject({
      method: "GET", url: "/v1/leaderboard/me",
      headers: { authorization: `Bearer ${refresh}` },
    });
    expect(denied.statusCode).toBe(401);
    expect(getLeaderboard).not.toHaveBeenCalled();
  });
});
