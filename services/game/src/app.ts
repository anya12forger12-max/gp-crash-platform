import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Redis } from "ioredis";
import type { GameInfo, RoundState, FairnessSeeds, FairnessVerifyResult, Money } from "@gp/shared-types";
import {
  ERROR_CODES,
  clientSeedSchema,
  toMoney,
  toDecimal,
  moneyMul,
  multiplierAtElapsedMs,
  serviceTokenOk,
} from "@gp/shared-types";
import { randomUUID } from "node:crypto";
import { EventBus } from "@gp/event-bus";
import type { GameEnv } from "./env.js";
import type { GameRepository, RoundRow, BetRow, ServerSeedRow } from "./repo.js";
import type { CrashRoundEngine, PublishEvent } from "./engine.js";
import type { WalletClient } from "./wallet.js";

export interface GameConfig {
  minBet: Money;
  maxBet: Money;
  maxPayout: Money;
  houseEdge: number;
  bettingWindowMs: number;
  tickIntervalMs: number;
}

export interface GameBuildOptions {
  env: GameEnv;
  repo: GameRepository;
  redis: Redis;
  engine: CrashRoundEngine;
  wallet: WalletClient;
  publish?: PublishEvent;
}

function denom(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ request_id: "", error: { code, message } });
}

function pub(reply: FastifyReply, data: object): FastifyReply {
  return reply.code(200).send({ request_id: "", success: true, data });
}

function toGameInfo(row: { id: number; code: string; name: string; enabled: boolean }): GameInfo {
  return { id: row.id, code: row.code, name: row.name, enabled: row.enabled };
}

export async function buildGameService(opts: GameBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis, engine, wallet } = opts;
  const publish: PublishEvent = opts.publish ?? (async (type, payload) => new EventBus(env.REDIS_URL).publish(type, payload));
  void redis;

  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app);

  const authedUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const userId = req.headers["x-user-id"];
    return typeof userId === "string" && userId.length > 0 ? userId : null;
  };
  const serviceAuthed = (req: { headers: Record<string, unknown> }): boolean => {
    const token = req.headers["x-service-token"];
    return serviceTokenOk(req.headers, env.SERVICE_TOKEN);
  };

  const game = await repo.getGameByCode("crash") ?? { id: 0, code: "crash", name: "Crash", enabled: true };

  const loadConfig = async (): Promise<GameConfig> => {
    const [minBetRaw, maxBetRaw, maxPayoutRaw, houseEdgeRaw, bettingWindowRaw, tickRaw] = await Promise.all([
      repo.getConfig("min_bet"),
      repo.getConfig("max_bet"),
      repo.getConfig("max_payout"),
      repo.getConfig("house_edge"),
      repo.getConfig("betting_window_ms"),
      repo.getConfig("tick_interval_ms"),
    ]);
    return {
      minBet: toMoney(String(minBetRaw ?? "1")),
      maxBet: toMoney(String(maxBetRaw ?? "1000000")),
      maxPayout: toMoney(String(maxPayoutRaw ?? "1000000")),
      houseEdge: Number(houseEdgeRaw ?? 0.01),
      bettingWindowMs: Number(bettingWindowRaw ?? 5000),
      tickIntervalMs: Number(tickRaw ?? 100),
    };
  };

  const activeSeed = async (): Promise<ServerSeedRow> => {
    const seed = await repo.getActiveServerSeed();
    if (seed) return seed;
    return repo.createServerSeed(randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""));
  };

  const resolveUserSeed = async (userId: string): Promise<FairnessSeeds> => {
    const seed = await activeSeed();
    const userSeed = await repo.getUserSeed(userId, seed.id);
    const clientSeed = userSeed?.clientSeed ?? "changeme";
    const nonce = Number(userSeed?.nonce ?? "0");
    return { serverSeedHash: seed.seedHash, clientSeed, nonce };
  };

  // ---------- health ----------
  app.get("/health", async (_req, reply) => {
    return reply.code(200).send({ status: "ok", service: "game" });
  });

  // ---------- public: games ----------
  app.get("/v1/games", async (_req, reply) => {
    const rows = await repo.listGames();
    return pub(reply, { items: rows.map(toGameInfo) });
  });

  app.get("/v1/games/crash/current", async (_req, reply) => {
    const current = await engine.readCurrentRound();
    if (!current) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "no active round");
    const state: RoundState = {
      roundId: current.roundId,
      game: current.game,
      status: current.status,
      roundNumber: Number(current.roundNumber),
      serverSeedHash: current.serverSeedHash,
      startsAt: current.startsAt ?? undefined,
      startedAt: current.startedAt ?? undefined,
      crashPoint: current.crashPoint,
    };
    return pub(reply, { state });
  });

  app.get("/v1/games/crash/rounds", async (req, reply) => {
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit ?? 20) || 20, 1), 100);
    const rows = await repo.listRecentRounds(game.id, limit);
    const items = rows.map((r) => ({
      roundId: r.id,
      roundNumber: Number(r.roundNumber),
      crashPoint: r.crashPoint,
      status: r.status,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
    }));
    return pub(reply, { items });
  });

  // ---------- public: fairness ----------
  app.get("/v1/games/fairness/seeds", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const seeds = await resolveUserSeed(userId);
    await repo.getOrCreateUserSeed(userId, (await activeSeed()).id, seeds.clientSeed, "0");
    return pub(reply, seeds);
  });

  app.post("/v1/games/fairness/client-seed", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const parsed = clientSeedSchema.safeParse((req.body as { clientSeed?: string })?.clientSeed);
    if (!parsed.success) return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid client seed");
    const seed = await activeSeed();
    await repo.setUserSeedClientSeed(userId, seed.id, parsed.data);
    return pub(reply, await resolveUserSeed(userId));
  });

  app.post("/v1/games/fairness/rotate", async (req, reply) => {
    const userId = authedUserId(req);
    if (!userId) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid x-user-id");
    const current = await engine.readCurrentRound();
    if (current && (current.status === "waiting" || current.status === "running")) {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "cannot rotate server seed while a round is active");
    }
    const oldSeed = await activeSeed();
    await repo.revealServerSeed(oldSeed.id);
    const newSeed = await repo.createServerSeed(randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""));
    return pub(reply, {
      revealedSeed: oldSeed.seed,
      revealedSeedHash: oldSeed.seedHash,
      serverSeedHash: newSeed.seedHash,
    });
  });

  app.get("/v1/games/fairness/verify/:roundId", async (req, reply) => {
    const round = await repo.getRound((req.params as { roundId: string }).roundId);
    if (!round) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "round not found");
    const serverSeed = await repo.getServerSeed(round.serverSeedId);
    const result: FairnessVerifyResult = {
      roundId: round.id,
      game: game.code,
      serverSeed: serverSeed?.revealed ? serverSeed.seed : null,
      clientSeed: round.clientSeed,
      nonce: Number(round.nonce),
      crashPoint: round.crashPoint,
      verifiedAt: new Date().toISOString(),
    };
    return pub(reply, result);
  });

  // ---------- internal: bets (called by realtime gateway) ----------
  app.post("/internal/bets/place", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as {
      userId?: string;
      roundId?: string;
      amount?: string;
      autoCashout?: string;
      idempotencyKey?: string;
    };
    if (!body.userId || !body.roundId || !body.amount || !body.idempotencyKey) {
      return denom(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId, roundId, amount, idempotencyKey required");
    }
    const round = await engine.readCurrentRound();
    if (!round || round.roundId !== body.roundId) {
      return denom(reply, 404, ERROR_CODES.NOT_FOUND, "round not found");
    }
    if (round.status !== "waiting") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bets only accepted in WAITING");
    }
    const config = await loadConfig();
    const amount = toMoney(body.amount);
    if (toDecimal(amount).lt(toDecimal(config.minBet)) || toDecimal(amount).gt(toDecimal(config.maxBet))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "amount outside min/max bet");
    }
    let autoCashout: Money | null = null;
    if (body.autoCashout) {
      autoCashout = toMoney(body.autoCashout);
      if (toDecimal(autoCashout).lte(1)) return denom(reply, 422, ERROR_CODES.VALIDATION_ERROR, "autoCashout must be above 1");
    }

    const existing = await repo.findBetByIdempotencyKey(body.idempotencyKey);
    if (existing) return pub(reply, { bet: existing, replay: true });

    const betId = randomUUID();
    const walletKey = `bet:${betId}`;
    const wm = await wallet.debit({ userId: body.userId, amount, type: "bet", idempotencyKey: walletKey });
    if (!wm.ok) {
      const code = wm.code === "INSUFFICIENT_FUNDS" ? wm.code : wm.code ?? ERROR_CODES.UNAUTHORIZED;
      const status = wm.code === "INSUFFICIENT_FUNDS" ? 422 : wm.code === "IDEMPOTENCY_CONFLICT" ? 409 : 500;
      return denom(reply, status, code as string, wm.message ?? "wallet debit failed");
    }

    const userSeed = await repo.getUserSeed(body.userId, (await activeSeed()).id);
    const clientSeed = userSeed?.clientSeed ?? "changeme";
    const nonce = await repo.nextUserSeedNonce(body.userId, (await activeSeed()).id);

    const bet = await repo.insertBet({
      id: betId,
      userId: body.userId,
      roundId: round.roundId,
      gameId: game.id,
      amount,
      autoCashout,
      clientSeed,
      nonce,
      idempotencyKey: body.idempotencyKey,
    });
    await engine.addLiveBet(round.roundId, { betId, userId: body.userId, amount, autoCashout, status: "placed" });
    await publish("bet.placed", {
      betId,
      userId: body.userId,
      roundId: round.roundId,
      game: game.code,
      amount,
    });
    return pub(reply, { bet, balance: wm.balance, roundNumber: Number(round.roundNumber) });
  });

  app.post("/internal/bets/:id/cashout", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string };
    const bet = await repo.getBet((req.params as { id: string }).id);
    if (!bet) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    if (bet.userId !== body.userId) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "bet belongs to another user");
    if (bet.status !== "placed") return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet not cashable");

    const current = await engine.readCurrentRound();
    if (!current || current.status !== "running") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "round not RUNNING");
    }
    const startedAtMs = current.startedAt ? Date.parse(current.startedAt) : Date.now();
    const multiplier = multiplierAtElapsedMs(Date.now() - startedAtMs);
    if (toDecimal(multiplier).gte(toDecimal(current.crashPoint))) {
      return denom(reply, 422, ERROR_CODES.ROUND_CRASHED, "round already crashed");
    }
    const config = await loadConfig();
    const payout = moneyMul(bet.amount, multiplier);
    if (toDecimal(payout).gt(toDecimal(config.maxPayout))) {
      return denom(reply, 422, ERROR_CODES.BET_LIMIT, "payout exceeds max payout");
    }

    const wm = await wallet.credit({ userId: bet.userId, amount: payout, type: "payout", idempotencyKey: `cashout:${bet.id}` });
    if (!wm.ok) return denom(reply, 500, wm.code ?? "WALLET_ERROR", wm.message ?? "wallet credit failed");

    await engine.cashOutBet(current.roundId, { betId: bet.id, userId: bet.userId, amount: bet.amount, autoCashout: bet.autoCashout, status: "placed" }, payout, multiplier);
    return pub(reply, { betId: bet.id, multiplier, payout, balance: wm.balance });
  });

  app.post("/internal/bets/:id/cancel", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const body = (req.body ?? {}) as { userId?: string };
    const bet = await repo.getBet((req.params as { id: string }).id);
    if (!bet) return denom(reply, 404, ERROR_CODES.NOT_FOUND, "bet not found");
    if (bet.userId !== body.userId) return denom(reply, 403, ERROR_CODES.FORBIDDEN, "bet belongs to another user");
    if (bet.status !== "placed") return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bet not cancellable");
    const current = await engine.readCurrentRound();
    if (!current || current.status !== "waiting") {
      return denom(reply, 422, ERROR_CODES.BET_WINDOW_CLOSED, "bets only cancellable in WAITING");
    }
    const wm = await wallet.credit({ userId: bet.userId, amount: bet.amount, type: "bet_refund", idempotencyKey: `cancel:${bet.id}` });
    if (!wm.ok) return denom(reply, 500, wm.code ?? "WALLET_ERROR", wm.message ?? "wallet credit failed");
    await repo.setBetCancelled(bet.id);
    await engine.removeLiveBet(current.roundId, bet.id, bet.amount);
    await publish("bet.settled", {
      betId: bet.id,
      userId: bet.userId,
      roundId: bet.roundId,
      game: game.code,
      amount: bet.amount,
      multiplier: bet.amount,
      payout: "0",
      status: "cancelled",
    });
    return pub(reply, { betId: bet.id, balance: wm.balance });
  });

  app.get("/internal/stats/live", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const current = await engine.readCurrentRound();
    const exposure = current ? await engine.getRoundExposure(current.roundId) : "0";
    return pub(reply, {
      roundId: current?.roundId ?? null,
      status: current?.status ?? "idle",
      multiplier: current?.multiplier ?? null,
      crashPoint: current?.crashPoint ?? null,
      totalExposure: exposure,
    });
  });

  app.get("/internal/rounds/:roundId/exposure", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { roundId } = req.params as { roundId: string };
    const exposure = await engine.getRoundExposure(roundId);
    return pub(reply, { roundId, exposure });
  });

  app.get("/internal/rounds/:roundId/bets/count", async (req, reply) => {
    if (!serviceAuthed(req)) return denom(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    const { roundId } = req.params as { roundId: string };
    const count = await engine.countLiveBets(roundId);
    return pub(reply, { roundId, count });
  });

  return app;
}

export type { BetRow, RoundRow };