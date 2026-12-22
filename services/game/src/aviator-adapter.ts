import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import {
  AVIATOR_ERROR_CODES,
  ERROR_CODES,
  aviatorFairnessVerifySchema,
  aviatorOperatorRoundsQuerySchema,
  aviatorPaginationSchema,
  aviatorSettingsSchema,
  computeCrashPoint,
  decodeAviatorCursor,
  encodeAviatorCursor,
  platformErrorCode,
  serverSeedHash,
  toDecimal,
  toMoney,
  type Money,
} from "@gp/shared-types";
import { timeCursor, topCursor } from "./aviator-cursor.js";
import type { BetRow, GameRepository, RoundRow } from "./repo.js";
import type { CrashRoundEngine } from "./engine.js";
import type { WalletClient } from "./wallet.js";
import { serviceTokenOk } from "@gp/shared-types";

export interface AviatorAdapterConfig {
  minBet: Money;
  maxBet: Money;
  maxPayout: Money;
  houseEdge: number;
  serviceToken: string;
}

export interface AviatorAdapterDeps {
  app: FastifyInstance;
  repo: GameRepository;
  engine: CrashRoundEngine;
  wallet: WalletClient;
  redis: Redis;
  config: AviatorAdapterConfig;
}

const DEFAULT_SETTINGS = { sound: true, language: "en", theme: "dark" as const };
const SETTINGS_KEY = (userId: string) => `aviator:settings:${userId}`;

function mappedPlatformCode(code: string): string {
  return Object.values(AVIATOR_ERROR_CODES).includes(code as never)
    ? platformErrorCode(code as never)
    : code === "NOT_FOUND" ? ERROR_CODES.NOT_FOUND : ERROR_CODES.INTERNAL_ERROR;
}

function requestId(req: FastifyRequest): string {
  const value = req.headers["x-request-id"];
  // A direct service call may not have the gateway's correlation header. The
  // reference error shape still expects a non-empty `error.requestId`, so mint
  // one instead of echoing an empty string.
  return typeof value === "string" && value.length > 0 ? value : randomUUID();
}

function denom(req: FastifyRequest, reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  const id = requestId(req);
  return reply.code(status).send({
    request_id: id,
    error: {
      code,
      message,
      // The reference Aviator envelope names it `error.requestId`; retain the
      // platform's top-level `request_id` alias for existing consumers.
      requestId: id,
      details: { platformCode: mappedPlatformCode(code) },
    },
  });
}

function pub(req: FastifyRequest, reply: FastifyReply, data: object): FastifyReply {
  return reply.code(200).send({ request_id: requestId(req), success: true, data });
}

function authedUserId(req: FastifyRequest): string | null {
  const value = req.headers["x-user-id"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Money crosses the wire as a canonical 8dp string, never a bare Decimal toString. */
function money8(value: Money | string): string {
  return toDecimal(value).toFixed(8);
}

/** Two-decimal display form; money inside the platform stays 8dp. */
function displayMultiplier(value: Money | number | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return toDecimal(String(value)).toFixed(2);
}

/**
 * Aviator names panels `1|2`; the canonical web client names them `f|s`. The
 * database persists that choice, so a reconnect/history read must not invent a
 * panel from a hash. Legacy rows default to `f`, and `panelForBet` is only a
 * fallback for foreign read models that did not select the column.
 */
function aviatorPanel(row: BetRow): 1 | 2 {
  if (row.panel === "s") return 2;
  if (row.panel === "f") return 1;
  return panelForBet(row.id);
}

function panelForBet(betId: string): 1 | 2 {
  return parseInt(createHash("sha256").update(betId).digest("hex").slice(0, 1), 16) % 2 === 0 ? 1 : 2;
}

/** Reference bet states; preserve platform states only on canonical routes. */
function aviatorBetStatus(status: BetRow["status"]): string {
  switch (status) {
    case "cashed_out": return "won";
    case "cancelled": return "void";
    case "placed": return "placed";
    case "lost": return "lost";
    default: return status;
  }
}

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function roundView(row: RoundRow): Record<string, unknown> {
  const settled = row.status === "crashed" || row.status === "settled";
  const state = row.status === "settled" ? "SETTLING" : row.status === "crashed" ? "CRASHED" : "BETTING";
  return {
    roundId: row.id,
    state,
    seedHash: row.seedHash,
    ...(settled ? { crashPoint: displayMultiplier(row.crashPoint) } : {}),
    createdAt: iso(row.createdAt),
  };
}

function betView(row: BetRow): Record<string, unknown> {
  return {
    betId: row.id,
    roundId: row.roundId,
    panel: aviatorPanel(row),
    stake: money8(row.amount),
    autoCashout: displayMultiplier(row.autoCashout) ?? null,
    cashedAt: displayMultiplier(row.cashoutMultiplier) ?? null,
    payout: money8(row.payout),
    status: aviatorBetStatus(row.status),
    createdAt: iso(row.createdAt),
  };
}

// Cursor normalisation lives in `aviator-cursor.ts`; see `timeCursor`/`topCursor`.

async function readSettings(redis: Redis, userId: string) {
  const raw = await redis.get(SETTINGS_KEY(userId));
  if (!raw) return DEFAULT_SETTINGS;
  try {
    return aviatorSettingsSchema.parse(JSON.parse(raw));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * Prompt 1's player REST adapter. It is additive: canonical `/v1/games/*`
 * routes keep their existing shapes, and these routes are reached through the
 * gateway's root-level `/v1/*` rewrites.
 */
export function registerAviatorAdapterRoutes(deps: AviatorAdapterDeps): void {
  const { app, repo, engine, wallet, redis, config } = deps;

  app.get("/v1/aviator/me", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const balance = await wallet.balance(userId);
    return pub(req, reply, {
      playerId: userId,
      currency: balance?.currency ?? "INR",
      balance: money8(balance?.amount ?? toMoney(0)),
      limits: { minBet: money8(config.minBet), maxBet: money8(config.maxBet), maxWin: money8(config.maxPayout) },
      settings: await readSettings(redis, userId),
    });
  });

  app.get("/v1/aviator/rounds", async (req, reply) => {
    const parsed = aviatorOperatorRoundsQuerySchema.safeParse(req.query);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid pagination");
    const decoded = decodeAviatorCursor(parsed.data.cursor, "rounds");
    // Shared `aviator-cursor` module validates UUID + date-parse before the DB
    // query, so a malformed cursor stays a 422 and never reaches Postgres typed columns.
    const cursor = timeCursor(decoded);
    if (parsed.data.cursor && (!decoded || !cursor)) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid rounds cursor");
    const game = await repo.getGameByCode("crash");
    if (!game) return denom(req, reply, 404, "NOT_FOUND", "crash game not configured");
    // The schema accepts only a real ISO instant. Normalise it so an offset
    // form (`+05:30`) reaches Postgres as the equivalent UTC instant instead of
    // relying on the driver's own parsing of the raw string.
    const page = await repo.listRoundsCursor(game.id, cursor, parsed.data.limit, {
      ...(parsed.data.from ? { from: new Date(parsed.data.from).toISOString() } : {}),
      ...(parsed.data.to ? { to: new Date(parsed.data.to).toISOString() } : {}),
    });
    return pub(req, reply, {
      items: page.items.map(roundView),
      nextCursor: page.nextCursor ? encodeAviatorCursor({ v: 1, kind: "rounds", ...page.nextCursor }) : null,
    });
  });

  app.get("/v1/aviator/rounds/:roundId", async (req, reply) => {
    const { roundId } = req.params as { roundId: string };
    const row = await repo.getRound(roundId);
    if (!row) return denom(req, reply, 404, "NOT_FOUND", "round not found");
    const seed = await repo.getServerSeed(row.serverSeedId);
    const settled = row.status === "crashed" || row.status === "settled";
    return pub(req, reply, {
      ...roundView(row),
      ...(settled && seed?.revealed
        ? { serverSeed: seed.seed, crashPoint: displayMultiplier(row.crashPoint) }
        : {}),
    });
  });

  app.get("/v1/aviator/bets", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = aviatorPaginationSchema.safeParse(req.query);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid pagination");
    const decoded = decodeAviatorCursor(parsed.data.cursor, "bets");
    // Shared `aviator-cursor` module validates UUID + date-parse before the DB
    // query, so a malformed cursor stays a 422 and never reaches Postgres typed columns.
    const cursor = timeCursor(decoded);
    if (parsed.data.cursor && (!decoded || !cursor)) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid bets cursor");
    const page = await repo.listUserBets(userId, cursor, parsed.data.limit);
    return pub(req, reply, {
      items: page.items.map(betView),
      nextCursor: page.nextCursor ? encodeAviatorCursor({ v: 1, kind: "bets", ...page.nextCursor }) : null,
    });
  });

  app.get("/v1/aviator/bets/:betId", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const { betId } = req.params as { betId: string };
    const row = await repo.getBet(betId);
    // Another player's bet is indistinguishable from a missing one.
    if (!row || row.userId !== userId) return denom(req, reply, 404, "NOT_FOUND", "bet not found");
    return pub(req, reply, betView(row));
  });

  app.get("/v1/aviator/stats/top", async (req, reply) => {
    const period = (req.query as { period?: string }).period ?? "day";
    if (!["day", "month", "year"].includes(period)) {
      return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "period must be day, month or year");
    }
    const parsed = aviatorPaginationSchema.safeParse(req.query);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid pagination");
    const decoded = decodeAviatorCursor(parsed.data.cursor, "top");
    const cursor = topCursor(decoded);
    if (parsed.data.cursor && (!decoded || !cursor)) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid top cursor");
    const since = Date.now() - (period === "day" ? 86_400_000 : period === "month" ? 2_592_000_000 : 31_536_000_000);
    // Over-fetch a window of in-window ranked wins, then page through it.
    const limit = parsed.data.limit;
    const rows = await repo.listTopSettledBets(limit + 1, cursor, new Date(since).toISOString());
    const inWindow = rows
      .filter((row) => new Date(iso(row.createdAt)).getTime() >= since);
    const hasMore = inWindow.length > limit;
    const items = (hasMore ? inWindow.slice(0, limit) : inWindow).map((row) => ({
      betId: row.id,
      username: `player_${row.userId.slice(0, 6)}`,
      payout: money8(row.payout),
      multiplier: displayMultiplier(row.cashoutMultiplier) ?? "1.00",
      createdAt: iso(row.createdAt),
    }));
    const last = items[items.length - 1];
    return pub(req, reply, {
      period,
      items,
      nextCursor: hasMore && last ? encodeAviatorCursor({
        v: 1, kind: "top", id: inWindow[limit - 1]!.id,
        createdAt: inWindow[limit - 1]!.createdAt,
        multiplier: displayMultiplier(inWindow[limit - 1]!.cashoutMultiplier) ?? "1.00",
        payout: money8(inWindow[limit - 1]!.payout),
      }) : null,
    });
  });

  app.post("/v1/aviator/fairness/verify", async (req, reply) => {
    const parsed = aviatorFairnessVerifySchema.safeParse(req.body);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid verification payload");
    const { serverSeed, clientSeed, nonce } = parsed.data;
    const crash = computeCrashPoint(serverSeed, clientSeed, nonce ?? 0, config.houseEdge);
    return pub(req, reply, {
      seedHash: serverSeedHash(serverSeed),
      crashPoint: displayMultiplier(crash.toFixed()) ?? "1.00",
      algorithm: "hmac-sha256-v1",
    });
  });

  app.get("/v1/aviator/rules", async (req, reply) => {
    return pub(req, reply, {
      version: "v1",
      rtp: toDecimal(1).minus(toDecimal(config.houseEdge)).toFixed(4),
      houseEdge: toDecimal(config.houseEdge).toFixed(4),
      minBet: money8(config.minBet),
      maxBet: money8(config.maxBet),
      maxWin: money8(config.maxPayout),
      rules: [
        "Bets are accepted only during the betting window.",
        "The crash point is committed before betting opens and revealed after the round.",
        "Cash-out pays the server multiplier at the moment the claim is accepted.",
        "This is a fictional play-money game; no real funds are accepted or paid.",
      ],
    });
  });

  app.put("/v1/aviator/settings", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = aviatorSettingsSchema.safeParse(req.body);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid settings");
    await redis.set(SETTINGS_KEY(userId), JSON.stringify(parsed.data));
    return pub(req, reply, parsed.data);
  });

  /** Signed operator report path; the gateway authenticates the operator call. */
  app.get("/internal/aviator/players/:playerId/bets", async (req, reply) => {
    if (!serviceTokenOk(req.headers, config.serviceToken)) {
      return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const { playerId } = req.params as { playerId: string };
    const parsed = aviatorPaginationSchema.safeParse(req.query);
    if (!parsed.success) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid pagination");
    const decoded = decodeAviatorCursor(parsed.data.cursor, "bets");
    const cursor = timeCursor(decoded);
    if (parsed.data.cursor && (!decoded || !cursor)) return denom(req, reply, 422, AVIATOR_ERROR_CODES.VALIDATION_FAILED, "invalid bets cursor");
    const page = await repo.listUserBets(playerId, cursor, parsed.data.limit);
    return pub(req, reply, {
      items: page.items.map(betView),
      nextCursor: page.nextCursor ? encodeAviatorCursor({ v: 1, kind: "bets", ...page.nextCursor }) : null,
    });
  });

  // Referenced by realtime's snapshot adapter: current round without an extra
  // HTTP hop from the gateway. Never exposes the in-flight crash point.
  app.get("/internal/aviator/current", async (req, reply) => {
    if (!serviceTokenOk(req.headers, config.serviceToken)) {
      return denom(req, reply, 401, AVIATOR_ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const current = await engine.readCurrentRound();
    if (!current) return pub(req, reply, { round: null });
    return pub(req, reply, {
      round: {
        id: current.roundId,
        state: current.status === "waiting" ? "BETTING" : current.status === "running" ? "FLYING" : current.status === "crashed" ? "CRASHED" : "SETTLING",
        seedHash: current.serverSeedHash,
        ...(current.startsAt ? { bettingEndsAt: new Date(current.startsAt).getTime() } : {}),
        ...(current.startedAt ? { flightStart: new Date(current.startedAt).getTime() } : {}),
      },
    });
  });
}
