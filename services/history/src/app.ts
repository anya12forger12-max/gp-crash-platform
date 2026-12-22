import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import {
  ERROR_CODES,
  type ApiErrorResponse,
  type ApiSuccessResponse,
  serviceTokenOk,
  topWinsLimitSchema,
  topWinsPeriodSchema,
  type TopWinsResponse,
} from "@gp/shared-types";
import type { HistoryEnv } from "./env.js";
import {
  LEADERBOARD_CATEGORIES,
  TOP_WINS_GAME,
  type HistoryRepository,
  type BetHistoryRow,
  type LeaderboardCategory,
} from "./repo.js";
import {
  isBetStatus,
  maskOrdered,
  periodWindow,
  rankWinners,
  summarise,
  toTopWins,
  topWinsWindow,
  type LeaderboardPeriod,
} from "./history.js";

declare module "fastify" {
  interface FastifyRequest {
    history?: { userId: string };
  }
}

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const value = headers[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function success<T>(data: T, requestId: string): ApiSuccessResponse<T> {
  return { request_id: requestId, success: true, data };
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = { request_id: requestId, error: { code, message, ...(details ? { details } : {}) } };
  return reply.code(status).send(body);
}

/**
 * Undefined is fine (no bound); a string must parse as a timestamp.
 *
 * The repository binds these with `::timestamptz`, and Postgres rejects an
 * unparseable value with an error the route turned into a 500.
 */
function isTimestamp(value: string | undefined): boolean {
  return value === undefined || !Number.isNaN(Date.parse(value));
}

function publicBet(row: BetHistoryRow) {
  return {
    betId: row.betId,
    roundId: row.roundId,
    game: row.game,
    amount: row.amount,
    multiplier: row.multiplier,
    payout: row.payout,
    status: row.status,
    serverSeedHash: row.serverSeedHash,
    clientSeed: row.clientSeed,
    nonce: row.nonce,
    placedAt: row.placedAt,
    settledAt: row.settledAt,
  };
}

export interface HistoryAppDeps {
  env: HistoryEnv;
  repo: HistoryRepository;
}

export async function buildHistoryService(deps: HistoryAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  registerErrorHandler(app as any);

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true } satisfies FastifyCorsOptions);

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  const reqId = (req: FastifyRequest): string => String(req.headers["x-request-id"] ?? "");

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return;
    }
    req.history = { userId };
  };

  app.get("/health", async () => ({ status: "ok", service: "history" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.recentForUser("00000000-0000-0000-0000-000000000000", 1);
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---- GET /v1/history/bets ----
  app.get("/v1/history/bets", { preHandler: requireUser }, async (req, reply) => {
    const q = req.query as { game?: string; status?: string; from?: string; to?: string; limit?: string; offset?: string };
    if (q.status && !isBetStatus(q.status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be cashed_out, lost or cancelled");
    }
    // from/to are bound as ::timestamptz, so a value Postgres cannot parse
    // surfaced as a 500 from inside the query; a client typo is a 400
    if (!isTimestamp(q.from) || !isTimestamp(q.to)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "from and to must be valid timestamps");
    }
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const filter = {
      userId: req.history!.userId,
      game: q.game,
      status: q.status as never,
      from: q.from,
      to: q.to,
    };
    const [rows, total] = await Promise.all([
      repo.listBets({ ...filter, limit, offset }),
      repo.countBets(filter),
    ]);
    return reply.code(200).send(
      success({ items: rows.map(publicBet), total, limit, offset, summary: summarise(rows) }, reqId(req)),
    );
  });

  // ---- GET /v1/history/bets/:id ----
  /**
   * The column is a uuid, so an arbitrary path segment reached Postgres and
   * came back as a 500 (invalid input syntax for uuid) instead of "not found".
   * A malformed id cannot name a bet; answering 404 keeps the route from
   * confirming anything about ids that do exist. The shape is checked
   * permissively (not zod's RFC-strict uuid) because the platform also mints
   * sha-derived ids with arbitrary version/variant nibbles.
   */
  const BET_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  app.get<{ Params: { id: string } }>("/v1/history/bets/:id", { preHandler: requireUser }, async (req, reply) => {
    if (!BET_ID_SHAPE.test(req.params.id)) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    }
    const row = await repo.findBet(req.params.id);
    // 404 for another user's bet rather than 403: do not confirm it exists
    if (!row || row.userId !== req.history!.userId) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    }
    return reply.code(200).send(
      success({ ...publicBet(row), verifyPath: `/fairness/verify/${row.roundId}` }, reqId(req)),
    );
  });

  // ---- GET /v1/leaderboard/categorised ----
  // `category` is validated against a closed enum before it reaches SQL. It is
  // never interpolated from the request.
  app.get("/v1/leaderboard/categorised", async (req, reply) => {
    const q = req.query as { category?: string; limit?: string; period?: string };
    const category = q.category ?? "winnings";
    if (!LEADERBOARD_CATEGORIES.includes(category as LeaderboardCategory)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "unknown category");
    }
    const period: LeaderboardPeriod = q.period === "weekly" ? "weekly" : "daily";
    const { from, to } = periodWindow(period, new Date());
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50) || 50));
    const rows = await repo.leaderboardCategorised(from, to, limit, category as LeaderboardCategory);
    // Public, masked data: a short shared cache is safe and keeps repeat lobby
    // visits off the heaviest ledger query. Private routes are never cached.
    reply.header("cache-control", "public, max-age=15");
    // masked exactly like the single-purpose leaderboard: a public ranking must
    // not publish raw usernames or ids
    return reply.code(200).send(
      success(
        { category, period, from: from.toISOString(), to: to.toISOString(),
          // maskOrdered, not rankWinners: the query already ordered and filtered
          // for the requested category, and rankWinners would re-sort by payout
          entries: maskOrdered(rows, { mask: env.LEADERBOARD_MASK }) },
        reqId(req),
      ),
    );
  });

  // ---- GET /v1/analytics/games ----
  // Operator-facing. Derived from the bet ledger rather than from any service's
  // own reporting, so RTP is verifiable against the settlement record of truth.
  app.get("/v1/analytics/games", { preHandler: requireUser }, async (req, reply) => {
    const q = req.query as { period?: string };
    const period: LeaderboardPeriod = q.period === "weekly" ? "weekly" : "daily";
    const { from, to } = periodWindow(period, new Date());
    return reply.code(200).send(
      success({ period, from: from.toISOString(), to: to.toISOString(), analytics: await repo.gameAnalytics(from, to) }, reqId(req)),
    );
  });

  // ---- GET /v1/leaderboard/top-wins ----
  // The legacy Aviator Top tab was a feed of individual wins, not the aggregated
  // player ranking below. It is a separate route so neither contract is quietly
  // changed: `period` is a closed enum and an unknown value is a 400, not a
  // silent fall back to "today".
  app.get("/v1/leaderboard/top-wins", async (req, reply) => {
    const q = req.query as { period?: string; limit?: string };
    const parsed = topWinsPeriodSchema.safeParse(q.period ?? "day");
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "period must be day, month or year");
    }
    const period = parsed.data;
    const limited = topWinsLimitSchema.safeParse(q.limit);
    if (!limited.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "limit must be an integer between 1 and 100");
    }
    const limit = limited.data;
    const { from, to } = topWinsWindow(period, new Date());
    const rows = await repo.topWins(from, to, limit, TOP_WINS_GAME);
    const response: TopWinsResponse = {
      period,
      from: from.toISOString(),
      to: to.toISOString(),
      // Masking is part of this route's contract, not a deployment toggle:
      // the aggregated leaderboard may opt out, this public feed may not.
      entries: toTopWins(rows, { mask: true }),
    };
    return reply.code(200).send(success(response, reqId(req)));
  });

  // ---- GET /v1/leaderboard ----
  app.get("/v1/leaderboard", async (req, reply) => {
    const q = req.query as { period?: string };
    const period: LeaderboardPeriod = q.period === "weekly" ? "weekly" : "daily";
    const { from, to } = periodWindow(period, new Date());
    const rows = await repo.leaderboard(from, to, 50);
    reply.header("cache-control", "public, max-age=15");
    return reply.code(200).send(
      success({ period, from: from.toISOString(), to: to.toISOString(), entries: rankWinners(rows, { limit: 50, mask: env.LEADERBOARD_MASK }) }, reqId(req)),
    );
  });

  // ---- internal, for the admin user-detail screen ----
  app.get<{ Params: { id: string } }>("/internal/users/:id/bets", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    const q = req.query as { limit?: string };
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 20) || 20));
    const rows = await repo.recentForUser(req.params.id, limit);
    return reply.code(200).send(success({ items: rows.map(publicBet) }, reqId(req)));
  });

  // GDPR right-to-erasure: bet history is retained for audit/compliance (anonymised),
  // but the internal endpoint acknowledges the cascade request.
  app.delete<{ Params: { id: string } }>("/internal/users/:id", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
    return reply.code(200).send(success({ ok: true, retained: "bet_history" }, reqId(req)));
  });

  return app;
}
