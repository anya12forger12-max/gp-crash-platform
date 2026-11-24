import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

import { buildChatService } from "../../services/chat/src/app.js";
import { buildCodenamesService } from "../../services/codenames/src/app.js";
import { buildGameEngineService } from "../../services/game-engine/src/app.js";
import { buildGinRummyService } from "../../services/gin-rummy/src/app.js";
import { buildLeaderboardService } from "../../services/leaderboard/src/app.js";
import { buildPictionaryService } from "../../services/pictionary/src/app.js";
import { mintAccessToken } from "../../services/auth/src/tokens.js";
import { signScoreEvent } from "../../services/leaderboard/src/score-event.js";

/**
 * The six game services forked in from great-gatsby, against a real database.
 *
 * They arrived as working code and as broken wiring, and the two were hard to
 * tell apart from the outside:
 *
 *  * they were handed the ports they used upstream, where chat was 3002,
 *    codenames 3005, game-engine 3003, gin-rummy 3006, leaderboard 3007 and
 *    pictionary 3004 -- here those are wallet, history, game, payment, vip and
 *    realtime's ports. Two services on one port is a connection refused or a
 *    request answered by the wrong service, depending on which container
 *    started first;
 *
 *  * they passed their Postgres connection string in `REDIS_URL`. In this
 *    platform `REDIS_URL` is a Redis address, so the pool was pointed at the
 *    wrong server: `pg` cannot speak the Redis protocol, and the service died
 *    on its first query. The schema now declares `DATABASE_URL` and the pool
 *    uses it;
 *
 *  * their handlers read `env.CORS_ORIGIN`, which their env schema never
 *    declared, so `pnpm -r typecheck` failed on all six.
 *
 * Each service is exercised here against the schema its own migration
 * creates: a room and a message for chat, a session and a join for the game
 * engine, a game for gin-rummy, a clue for codenames, a score for the
 * leaderboard, and a round with a guess for pictionary. The properties worth
 * proving are the ones a fake pool cannot: the rows really land in the
 * service's own schema, and a request without a token is refused.
 */

const BASE_IT_URL = process.env.IT_DATABASE_URL ?? "";
if (!BASE_IT_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const SECRET = "integration-access-secret-0123456789abcdef";
const SERVICE_TOKEN = "integration-service-token-0123456789";

/** the same throwaway database, with a different schema selected */
const forSchema = (schema: string): string =>
  `${BASE_IT_URL.split("?")[0]}?options=-csearch_path%3D${schema}`;

const baseEnv = {
  REDIS_URL: process.env.IT_REDIS_URL ?? "redis://localhost:6379",
  JWT_ACCESS_SECRET: SECRET,
  SERVICE_TOKEN,
  LOG_LEVEL: "silent",
  CORS_ORIGIN: "http://localhost:5173",
  REALTIME_URL: "http://localhost:3010",
};

const apps: FastifyInstance[] = [];

afterAll(async () => {
  for (const app of apps) await app.close();
});

/** The same access token Auth mints: account id in `sub`, not a forged `userId`. */
async function playerToken(_app: FastifyInstance, userId: string): Promise<string> {
  return mintAccessToken(SECRET, userId, "player", null, 15 * 60 * 1000);
}

describe("chat service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildChatService({ ...baseEnv, DATABASE_URL: forSchema("chat"), PORT: 3016 } as never);
    apps.push(app);
  });

  it("refuses an unauthenticated write and keeps the message in its own schema", async () => {
    const userId = randomUUID();
    const token = await playerToken(app, userId);
    // A fixed room name made this assertion depend on whatever earlier runs
    // left in the local schema; every run gets its own room instead.
    const roomName = `integration-${randomUUID()}`;

    const unauth = await app.inject({
      method: "POST",
      url: `/v1/chat/rooms/${roomName}/messages`,
      payload: { content: "hello" },
    });
    expect(unauth.statusCode).toBe(401);

    const room = await app.inject({
      method: "POST",
      url: "/v1/chat/rooms",
      headers: { authorization: `Bearer ${token}` },
      payload: { name: roomName },
    });
    expect(room.statusCode).toBe(201);

    const sent = await app.inject({
      method: "POST",
      url: `/v1/chat/rooms/${roomName}/messages`,
      headers: { authorization: `Bearer ${token}` },
      // the room is named in the body as well as in the path
      payload: { room: roomName, content: "hello from the integration suite" },
    });
    expect(sent.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/chat/rooms/${roomName}/messages`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listed.statusCode).toBe(200);
    const messages = listed.json().messages as Array<{ content: string; user_id: string }>;
    expect(messages.length).toBe(1);
    expect(messages[0]?.content).toBe("hello from the integration suite");
    // the author comes from the token, never from the request body
    expect(messages[0]?.user_id).toBe(userId);
  });
});

describe("game engine service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildGameEngineService({
      ...baseEnv,
      DATABASE_URL: forSchema("game_engine"),
      PORT: 3018,
    } as never);
    apps.push(app);
  });

  it("creates a session, seats the host, and lets a second player join", async () => {
    const host = randomUUID();
    const guest = randomUUID();
    const hostToken = await playerToken(app, host);
    const guestToken = await playerToken(app, guest);

    const created = await app.inject({
      method: "POST",
      url: "/v1/game/sessions",
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { game_type: "crash" },
    });
    expect(created.statusCode).toBe(201);
    const sessionId = created.json().session.id as string;

    const joined = await app.inject({
      method: "POST",
      url: `/v1/game/sessions/${sessionId}/join`,
      headers: { authorization: `Bearer ${guestToken}` },
      payload: { session_id: sessionId },
    });
    expect(joined.statusCode).toBe(200);

    const read = await app.inject({
      method: "GET",
      url: `/v1/game/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${hostToken}` },
    });
    expect(read.statusCode).toBe(200);
    const players = read.json().players as Array<{ user_id: string }>;
    expect(players.map((p) => p.user_id).sort()).toEqual([host, guest].sort());
  });
});

describe("gin-rummy service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildGinRummyService({
      ...baseEnv,
      DATABASE_URL: forSchema("gin_rummy"),
      PORT: 3019,
    } as never);
    apps.push(app);
  });

  it("creates a game and lets the opponent take the second seat", async () => {
    const player1 = randomUUID();
    const player2 = randomUUID();
    const token1 = await playerToken(app, player1);
    const token2 = await playerToken(app, player2);

    const created = await app.inject({
      method: "POST",
      url: "/v1/gin-rummy/games",
      headers: { authorization: `Bearer ${token1}` },
      payload: { session_id: randomUUID() },
    });
    expect(created.statusCode).toBe(201);
    const gameId = created.json().game.id as string;

    const joined = await app.inject({
      method: "POST",
      url: `/v1/gin-rummy/games/${gameId}/join`,
      headers: { authorization: `Bearer ${token2}` },
      payload: { game_id: gameId },
    });
    expect(joined.statusCode).toBe(200);

    const read = await app.inject({
      method: "GET",
      url: `/v1/gin-rummy/games/${gameId}`,
      headers: { authorization: `Bearer ${token1}` },
    });
    expect(read.statusCode).toBe(200);
    const game = read.json().game as { player1_id: string; player2_id: string };
    expect(game.player1_id).toBe(player1);
    expect(game.player2_id).toBe(player2);
  });
});

describe("codenames service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildCodenamesService({
      ...baseEnv,
      DATABASE_URL: forSchema("codenames"),
      PORT: 3017,
    } as never);
    apps.push(app);
  });

  it("keeps a clue against the game it was given for", async () => {
    const host = randomUUID();
    const token = await playerToken(app, host);

    const created = await app.inject({
      method: "POST",
      url: "/v1/codenames/games",
      headers: { authorization: `Bearer ${token}` },
      payload: { session_id: randomUUID() },
    });
    expect(created.statusCode).toBe(201);
    const gameId = created.json().game.id as string;

    // a clue is only accepted while the game is active: a game that is still in
    // setup is answered 409 GAME_NOT_ACTIVE, which is the rule, not a fault
    const tooEarly = await app.inject({
      method: "POST",
      url: `/v1/codenames/games/${gameId}/clue`,
      headers: { authorization: `Bearer ${token}` },
      payload: { game_id: gameId, word: "platform", number: 3 },
    });
    expect(tooEarly.statusCode).toBe(409);

    const activated = await app.inject({
      method: "POST",
      url: `/v1/codenames/games/${gameId}/status`,
      headers: { authorization: `Bearer ${token}` },
      payload: { status: "active" },
    });
    expect(activated.statusCode).toBe(200);

    const clued = await app.inject({
      method: "POST",
      url: `/v1/codenames/games/${gameId}/clue`,
      headers: { authorization: `Bearer ${token}` },
      payload: { game_id: gameId, word: "platform", number: 3 },
    });
    expect(clued.statusCode).toBe(200);

    const read = await app.inject({
      method: "GET",
      url: `/v1/codenames/games/${gameId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const clues = read.json().clues as Array<{ word: string; number: number }>;
    expect(clues.length).toBe(1);
    expect(clues[0]?.word).toBe("platform");
    expect(clues[0]?.number).toBe(3);
  });
});

describe("leaderboard service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildLeaderboardService({
      ...baseEnv,
      DATABASE_URL: forSchema("leaderboard"),
      PORT: 3020,
    } as never);
    apps.push(app);
  });

  it("accepts a signed game result and reads it back on the public board", async () => {
    const userId = randomUUID();
    const unsigned = {
      type: "score.submitted" as const,
      eventId: randomUUID(),
      user_id: userId,
      username: `player_${userId.slice(0, 6)}`,
      game_type: "crash",
      score: 4200,
      result: { game: "crash", betId: randomUUID(), status: "cashed_out" as const, score: 4200, userId },
    };

    const rejected = await app.inject({
      method: "POST",
      url: "/v1/leaderboard/scores",
      headers: { authorization: `Bearer ${await playerToken(app, userId)}` },
      payload: unsigned,
    });
    expect(rejected.statusCode).toBe(401);

    const submitted = await app.inject({
      method: "POST",
      url: "/v1/leaderboard/scores",
      headers: { "x-service-token": SERVICE_TOKEN },
      payload: { ...unsigned, signature: signScoreEvent(unsigned, SERVICE_TOKEN) },
    });
    expect(submitted.statusCode).toBe(201);

    const board = await app.inject({ method: "GET", url: "/v1/leaderboard/crash" });
    expect(board.statusCode).toBe(200);
    const entries = board.json().entries as Array<{ user_id: string; score: number }>;
    const mine = entries.find((e) => e.user_id === userId);
    expect(mine).toBeDefined();
    expect(mine?.score).toBe(4200);
  });
});

describe("pictionary service", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildPictionaryService({
      ...baseEnv,
      DATABASE_URL: forSchema("pictionary"),
      PORT: 3021,
    } as never);
    apps.push(app);
  });

  it("creates a round with a word and records the guesses", async () => {
    const drawer = randomUUID();
    const guesser = randomUUID();
    const drawerToken = await playerToken(app, drawer);
    const guesserToken = await playerToken(app, guesser);

    const created = await app.inject({
      method: "POST",
      url: "/v1/pictionary/rounds",
      headers: { authorization: `Bearer ${drawerToken}` },
      payload: { session_id: randomUUID() },
    });
    expect(created.statusCode).toBe(201);
    const roundId = created.json().round.id as string;
    // the word is handed to the drawer; a guess of anything else is simply
    // wrong, and a wrong guess does not end the round
    const word = created.json().word as string;
    expect(word.length).toBeGreaterThan(0);

    const guessed = await app.inject({
      method: "POST",
      url: `/v1/pictionary/rounds/${roundId}/guess`,
      headers: { authorization: `Bearer ${guesserToken}` },
      payload: { round_id: roundId, guess: word },
    });
    expect(guessed.statusCode).toBe(200);
    expect(guessed.json().correct).toBe(true);

    const read = await app.inject({
      method: "GET",
      url: `/v1/pictionary/rounds/${roundId}`,
      headers: { authorization: `Bearer ${guesserToken}` },
    });
    const guesses = read.json().guesses as Array<{ guess: string; user_id: string }>;
    expect(guesses.length).toBe(1);
    expect(guesses[0]?.guess).toBe(word);
    expect(guesses[0]?.user_id).toBe(guesser);
  });
});
