// @vitest-environment node
import { describe, it } from "vitest";
import { randomUUID } from "node:crypto";
import { buildCodenamesService } from "../../services/codenames/src/app.js";
import { buildLeaderboardService } from "../../services/leaderboard/src/app.js";
import { buildPictionaryService } from "../../services/pictionary/src/app.js";

const BASE = "postgres://gp:gp_dev_password@localhost:5432/gp";
const forSchema = (s: string) => `${BASE}?options=-csearch_path%3D${s}`;
const base = {
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "integration-access-secret-0123456789abcdef",
  LOG_LEVEL: "silent",
  CORS_ORIGIN: "http://localhost:5173",
  REALTIME_URL: "http://localhost:3010",
};

describe("debug", () => {
  it("prints the failure bodies", async () => {
    const codenames = await buildCodenamesService({
      ...base,
      DATABASE_URL: forSchema("codenames"),
      PORT: 3017,
    } as never);
    const cToken = await codenames.jwt.sign({ userId: randomUUID(), username: "debug" });
    const cg = await codenames.inject({
      method: "POST",
      url: "/v1/codenames/games",
      headers: { authorization: `Bearer ${cToken}` },
      payload: { session_id: randomUUID() },
    });
    console.log("CODENAMES:", cg.statusCode, cg.body.slice(0, 400));

    const leaderboard = await buildLeaderboardService({
      ...base,
      DATABASE_URL: forSchema("leaderboard"),
      PORT: 3020,
    } as never);
    const lToken = await leaderboard.jwt.sign({ userId: randomUUID(), username: "debug" });
    const lb = await leaderboard.inject({
      method: "POST",
      url: "/v1/leaderboard/scores",
      headers: { authorization: `Bearer ${lToken}` },
      payload: { game_type: "crash", score: 10 },
    });
    console.log("LEADERBOARD:", lb.statusCode, lb.body.slice(0, 400));

    const pictionary = await buildPictionaryService({
      ...base,
      DATABASE_URL: forSchema("pictionary"),
      PORT: 3021,
    } as never);
    const pToken = await pictionary.jwt.sign({ userId: randomUUID(), username: "debug" });
    const pr = await pictionary.inject({
      method: "POST",
      url: "/v1/pictionary/rounds",
      headers: { authorization: `Bearer ${pToken}` },
      payload: { session_id: randomUUID() },
    });
    console.log("PICTIONARY:", pr.statusCode, pr.body.slice(0, 400));
  });
});
