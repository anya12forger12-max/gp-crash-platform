import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { ERROR_CODES, serviceTokenOk, toDecimal, checkMoney } from "@gp/shared-types";

import type { ResponsibleGamingEnv } from "./env.js";
import { DecisionCache, type ResponsibleGamingRepository } from "./repo.js";
import { evaluate, toCached, type DecisionInput } from "./decision.js";

/**
 * Responsible gaming service.
 *
 * Owns exclusions, limits and attestations, and is the single authority on
 * whether an account may act. Read-only for the enforcement path: it never moves
 * money, it only refuses.
 */

export interface BuildOptions {
  env: ResponsibleGamingEnv;
  repo: ResponsibleGamingRepository;
  cache?: DecisionCache;
  /** injectable for tests */
  now?: () => Date;
}

const headerString = (v: string | string[] | undefined): string | null => {
  if (Array.isArray(v)) return v[0] ?? null;
  return typeof v === "string" && v.length > 0 ? v : null;
};

const userIdOf = (req: FastifyRequest): string | null => headerString(req.headers["x-user-id"]);

const deny = (reply: any, status: number, code: string, message: string, extra?: Record<string, unknown>) =>
  reply.code(status).send({ error: { code, message, ...extra } });

export async function buildResponsibleGamingService(opts: BuildOptions) {
  const { env, repo } = opts;
  const now = opts.now ?? (() => new Date());
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  registerErrorHandler(app as any);
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });

  const nowIso = () => now().toISOString();

  const requireUser = async (req: FastifyRequest, reply: any): Promise<string | null> => {
    const userId = userIdOf(req);
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return null;
    }
    return userId;
  };

  const requireService = (req: FastifyRequest, reply: any): boolean => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      return false;
    }
    return true;
  };

  /** gather everything the decision needs, in parallel */
  async function gather(userId: string, windowSince: string) {
    const at = nowIso();
    const [exclusion, limits, attestation, depositedInWindow, netLossInWindow] = await Promise.all([
      repo.activeExclusion(userId, at),
      repo.getLimits(userId),
      repo.getAttestation(userId),
      repo.depositedSince(userId, windowSince),
      repo.netLossSince(userId, windowSince),
    ]);
    return { exclusion, limits, attestation, depositedInWindow, netLossInWindow };
  }

  const defaults = () => ({
    depositLimit: env.DEFAULT_DEPOSIT_LIMIT,
    lossLimit: env.DEFAULT_WEEKLY_LOSS_LIMIT,
    sessionLimitMinutes: env.DEFAULT_SESSION_LIMIT_MINUTES,
    maxSingleDeposit: env.MAX_DEPOSIT_AMOUNT,
  });

  const windowSince = () =>
    new Date(now().getTime() - env.DEPOSIT_LIMIT_WINDOW_HOURS * 3600_000).toISOString();

  app.get("/health", async () => ({ status: "ok", service: "responsible-gaming" }));

  // ---- the enforcement endpoint the gateway calls on every request ----
  app.post("/v1/internal/check", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const body = (req.body ?? {}) as { userId?: string; action?: DecisionInput["action"]; amount?: string };
    if (!body.userId || !body.action) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId and action are required");
    }
    const facts = await gather(body.userId, windowSince());
    const decision = evaluate({
      userId: body.userId,
      ...facts,
      defaults: defaults(),
      action: body.action,
      amount: body.amount,
      windowSince: windowSince(),
      requireAgeAttestation: env.REQUIRE_AGE_ATTESTATION,
      now: nowIso(),
    });
    return reply.code(200).send({ data: { decision: toCached(decision) } });
  });

  // ---- player-facing: self-exclusion ----
  // A player may ALWAYS exclude themselves, and the endpoint is deliberately
  // one-way. There is no "un-exclude" route, because a self-exclusion a player
  // can undo is not a self-exclusion.
  app.post("/v1/player/exclusions", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const body = (req.body ?? {}) as { type?: string; reason?: string; days?: number };

    // refusing when already excluded, rather than stacking records
    const existing = await repo.activeExclusion(userId, nowIso());
    if (existing) {
      return deny(reply, 409, "ALREADY_EXCLUDED", "this account is already excluded");
    }

    if (body.type === "self_exclusion") {
      const created = await repo.createExclusion({
        userId,
        type: "self_exclusion",
        reason: body.reason ?? null,
        startsAt: nowIso(),
        endsAt: null, // permanent
        setBy: "player",
      });
      // drop the cached decision immediately: the player must be locked out now,
      // not in up to DECISION_TTL_SECONDS
      await opts.cache?.invalidate(userId);
      return reply.code(201).send({ data: { exclusion: created } });
    }

    if (body.type === "cooling_off") {
      // strict on type, not just on value: silently coercing "7" here would be
      // the same sloppiness as accepting a JS number for a money amount
      const days = body.days;
      if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 365) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "days must be an integer between 1 and 365");
      }
      const endsAt = new Date(now().getTime() + days * 86_400_000).toISOString();
      const created = await repo.createExclusion({
        userId,
        type: "cooling_off",
        reason: body.reason ?? null,
        startsAt: nowIso(),
        endsAt,
        setBy: "player",
      });
      await opts.cache?.invalidate(userId);
      return reply.code(201).send({ data: { exclusion: created } });
    }

    return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "type must be self_exclusion or cooling_off");
  });

  app.get("/v1/player/exclusions", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    return reply.code(200).send({ data: { items: await repo.listExclusions(userId) } });
  });

  // ---- player-facing: limits ----
  // A player may only ever LOWER a limit. Raising is deliberately absent from the
  // player surface; the upsert below clamps to the platform default.
  app.put("/v1/player/limits", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const body = (req.body ?? {}) as { depositLimit?: string; lossLimit?: string; sessionLimitMinutes?: number };

    for (const [field, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue;
      if (field === "sessionLimitMinutes") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 5 || n > 1440) {
          return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "sessionLimitMinutes must be 5-1440");
        }
        continue;
      }
      const amount = checkMoney(value as string);
      if (!amount.ok) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, describe(field, amount.problem));
    }

    // clamp to the platform default so a player cannot raise past it
    const dep = body.depositLimit !== undefined
      ? minString(body.depositLimit, env.DEFAULT_DEPOSIT_LIMIT)
      : undefined;
    const loss = body.lossLimit !== undefined
      ? minString(body.lossLimit, env.DEFAULT_WEEKLY_LOSS_LIMIT)
      : undefined;

    const limits = await repo.upsertLimits({
      userId,
      depositLimit: dep,
      lossLimit: loss,
      sessionLimitMinutes: body.sessionLimitMinutes,
    });
    await opts.cache?.invalidate(userId);
    return reply.code(200).send({ data: { limits } });
  });

  app.get("/v1/player/limits", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const limits = await repo.getLimits(userId);
    // netLoss is included because the reward and tournament services need it to
    // bound a prize against the *remaining* allowance before the loss limit bites.
    // They were previously computing that themselves from a limit they could
    // read, which is only half the question: "under the limit" and "how much
    // headroom is left" are different facts, and only this service knows the
    // second one. It already computes the figure internally for /v1/internal/check.
    const netLoss = await repo.netLossSince(userId, windowSince());
    return reply.code(200).send({ data: { limits, defaults: defaults(), netLoss } });
  });

  // ---- attestations (the enforcement layer, pending a vendor) ----
  app.get("/v1/player/attestation", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    return reply.code(200).send({ data: { attestation: await repo.getAttestation(userId) } });
  });

  /**
   * Operator-side attestation write.
   *
   * This records the OUTCOME of an age/KYC check performed elsewhere. It is not a
   * verification implementation and must not be treated as one: there is no
   * document capture, no identity match, and no sanctions screening behind this
   * route. It exists so the platform can already refuse to serve an unverified
   * account, so that the refusal is already working on the day a vendor is wired
   * in rather than being retrofitted into a live money path.
   */
  app.post("/v1/internal/attestation", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const body = (req.body ?? {}) as {
      userId?: string;
      ageStatus?: AttestationStatusIn;
      ageBand?: string;
      kycStatus?: AttestationStatusIn;
      kycReference?: string;
    };
    if (!body.userId) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId is required");
    const attestation = await repo.setAttestation({
      userId: body.userId,
      ageStatus: body.ageStatus,
      ageBand: body.ageBand,
      kycStatus: body.kycStatus,
      kycReference: body.kycReference,
    });
    await opts.cache?.invalidate(body.userId);
    return reply.code(200).send({ data: { attestation } });
  });

  // GDPR right-to-erasure: internal cascade endpoint.
  app.delete("/internal/users/:id", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const { id } = req.params as { id: string };
    await repo.deleteUser(id);
    await opts.cache?.invalidate(id);
    return reply.code(200).send({ data: { ok: true } });
  });

  return { app };
}

type AttestationStatusIn = "unverified" | "pending" | "verified" | "rejected";

function describe(field: string, problem: string | undefined): string {
  return `${field}: ${problem ?? "invalid"}`;
}

/** the smaller of two decimal strings, as a canonical money string */
function minString(a: string, b: string): string {
  return toDecimal(a).lt(toDecimal(b)) ? a : b;
}

export { ERROR_CODES };
