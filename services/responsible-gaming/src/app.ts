import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ERROR_CODES, serviceTokenOk, toDecimal, checkMoney } from "@gp/shared-types";

import type { ResponsibleGamingEnv } from "./env.js";
import { ATTESTATION_STATUSES, DecisionCache, type ResponsibleGamingRepository } from "./repo.js";
import { DECISION_ACTIONS, evaluate, toCached } from "./decision.js";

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
  /** injectable for tests; Auth owns session liveness and session.revoked */
  fetchImpl?: typeof fetch;
}

const headerString = (v: string | string[] | undefined): string | null => {
  if (Array.isArray(v)) return v[0] ?? null;
  return typeof v === "string" && v.length > 0 ? v : null;
};

const userIdOf = (req: FastifyRequest): string | null => headerString(req.headers["x-user-id"]);

const deny = (reply: any, status: number, code: string, message: string, extra?: Record<string, unknown>) =>
  reply.code(status).send({ error: { code, message, ...extra } });

/**
 * The standard `/v1` success envelope (`{ request_id, success, data }`).
 *
 * The player routes below used to answer a bare `{ data }`. Every other
 * service answers the envelope, and `apps/web/src/api/client.ts` now rejects a
 * 2xx that is not the envelope -- without this, `/v1/player/limits` would be
 * reported to the player as an unreachable API instead of their limits.
 */
const success = (reply: any, data: Record<string, unknown>) => ({
  request_id: String(reply.getHeader("x-request-id") ?? ""),
  success: true as const,
  data,
});

/**
 * Bodies other services send to the internal routes.
 *
 * These used to be casts (`req.body as { ... }`), which validated nothing at
 * runtime. The two fields that matter most:
 *
 *  * `action` -- `evaluate` branches on it. An unrecognised string fell through
 *    every `=== "deposit"` check and returned `allowed`, so a caller that sent
 *    "depsoit" got a decision that skipped the deposit limit entirely. The
 *    gateway classifies routes, but a control that trusts its caller's spelling
 *    is not a control.
 *  * `userId` -- an id that is not a uuid is not rejected by this service, it
 *    is rejected by Postgres after the queries run (a 500), and it is also the
 *    decision-cache key.
 */
const internalCheckBodySchema = z.object({
  userId: z.string().uuid(),
  action: z.enum(DECISION_ACTIONS),
  /** money crosses service boundaries as a string; the evaluator validates it */
  amount: z.string().max(64).optional(),
  /** sid from the caller's JWT, used for the session-length limit */
  sessionId: z.string().min(8).max(128).optional(),
});

const ageDeclarationBodySchema = z.object({
  // DOB crosses the boundary only to be checked. It is never written to a
  // table: attestations store an age band, not personal identity data.
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** Whole years at `now`, or null for an impossible/future date. */
export function ageFromDob(dateOfBirth: string, now: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const born = new Date(Date.UTC(year, month - 1, day));
  if (
    born.getUTCFullYear() !== year ||
    born.getUTCMonth() !== month - 1 ||
    born.getUTCDate() !== day ||
    born.getTime() > now.getTime()
  ) {
    return null;
  }
  let age = now.getUTCFullYear() - year;
  if (
    now.getUTCMonth() < month - 1 ||
    (now.getUTCMonth() === month - 1 && now.getUTCDate() < day)
  ) {
    age -= 1;
  }
  return age;
}

const internalAttestationBodySchema = z.object({
  userId: z.string().uuid(),
  // age_band is varchar(16) and kyc_reference varchar(128); length belongs here
  // rather than surfacing as a 500 from the database
  ageStatus: z.enum(ATTESTATION_STATUSES).optional(),
  ageBand: z.string().min(1).max(16).optional(),
  kycStatus: z.enum(ATTESTATION_STATUSES).optional(),
  kycReference: z.string().min(1).max(128).optional(),
});

/** First failing field, for a message that names what the caller got wrong. */
const firstField = (error: z.ZodError): string => error.issues[0]?.path.join(".") || "body";

export async function buildResponsibleGamingService(opts: BuildOptions) {
  const { env, repo } = opts;
  const now = opts.now ?? (() => new Date());
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  registerErrorHandler(app as any);
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });

  /**
   * Carry the gateway's request id through to the answer. The success envelope
   * below reads it from the reply header; without this hook every
   * `request_id` in a responsible-gaming response was the empty string, so a
   * player report could not be matched to the gateway log line for the call.
   */
  app.addHook("onRequest", async (req, reply) => {
    const requestId = headerString(req.headers["x-request-id"]) ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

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

  /**
   * Cache invalidation stops future decisions from being served stale, but it
   * cannot close a socket or revoke a JWT that is already live. Auth owns
   * session liveness and publishes `session.revoked`; Realtime uses that event
   * to disconnect the account's sockets. This is the link between the two
   * controls, and it must not be best-effort: a 201 that hides a failed
   * revocation tells an excluded player they are safe while their session
   * remains open.
   */
  const revokeUserSessions = async (userId: string): Promise<void> => {
    const url = `${env.AUTH_URL.replace(/\/$/, "")}/internal/users/${encodeURIComponent(userId)}/logout-all`;
    // No body: claiming `content-type: application/json` made Fastify reject
    // the call with 400 (empty JSON body), so revocation never happened.
    const res = await (opts.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { "x-service-token": env.SERVICE_TOKEN },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`Auth session revocation returned ${res.status}`);
  };

  /**
   * The exclusion row is committed before revocation is attempted. Auth's
   * logout-all is idempotent, so a failed call can be retried; report the
   * incomplete operation instead of claiming success.
   */
  const revokeAfterExclusion = async (userId: string): Promise<boolean> => {
    try {
      await revokeUserSessions(userId);
      return true;
    } catch (err) {
      app.log.error({ err, userId }, "exclusion created but Auth session revocation failed");
      return false;
    }
  };

  /** gather everything the decision needs, in parallel */
  async function gather(userId: string, windowSince: string, sessionId?: string) {
    const at = nowIso();
    const [exclusion, limits, attestation, depositedInWindow, netLossInWindow, sessionStartedAt] =
      await Promise.all([
        repo.activeExclusion(userId, at),
        repo.getLimits(userId),
        repo.getAttestation(userId),
        repo.depositedSince(userId, windowSince),
        repo.netLossSince(userId, windowSince),
        sessionId ? repo.sessionStartedAt(userId, sessionId) : Promise.resolve(null),
      ]);
    return { exclusion, limits, attestation, depositedInWindow, netLossInWindow, sessionStartedAt };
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
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.getLimits("00000000-0000-0000-0000-000000000000");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database unavailable" });
    }
  });

  // ---- the enforcement endpoint the gateway calls on every request ----
  app.post("/v1/internal/check", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const body = (req.body ?? {}) as Record<string, unknown>;
    // keep the original message when the body is missing both required fields;
    // a value that is present but malformed names the offending field instead
    if (body.userId == null || body.action == null || body.userId === "" || body.action === "") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId and action are required");
    }
    const parsed = internalCheckBodySchema.safeParse(body);
    if (!parsed.success) {
      return deny(
        reply,
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `invalid request body (${firstField(parsed.error)})`,
      );
    }
    const { userId, action, amount, sessionId } = parsed.data;
    const facts = await gather(userId, windowSince(), sessionId);
    const decision = evaluate({
      userId,
      ...facts,
      defaults: defaults(),
      action,
      amount,
      sessionStartedAt: facts.sessionStartedAt,
      windowSince: windowSince(),
      requireAgeAttestation: env.REQUIRE_AGE_ATTESTATION,
      now: nowIso(),
    });
    return reply.code(200).send(success(reply, { decision: toCached(decision) }));
  });

  // ---- player-facing: self-exclusion ----
  // A player may ALWAYS exclude themselves, and the endpoint is deliberately
  // one-way. There is no "un-exclude" route, because a self-exclusion a player
  // can undo is not a self-exclusion.
  app.post("/v1/player/exclusions", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const body = (req.body ?? {}) as { type?: string; reason?: string; days?: number };

    // Refusing when already excluded avoids stacking records, but a player who
    // saw 409 after a failed revocation must still be able to finish it: Auth's
    // logout-all is idempotent, so retry it before returning the conflict.
    const existing = await repo.activeExclusion(userId, nowIso());
    if (existing) {
      if (!(await revokeAfterExclusion(userId))) {
        return deny(reply, 502, "SESSION_REVOCATION_FAILED", "exclusion is active but sessions could not be revoked; please retry");
      }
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
      if (!(await revokeAfterExclusion(userId))) {
        return deny(reply, 502, "SESSION_REVOCATION_FAILED", "exclusion saved but open sessions could not be revoked; please retry");
      }
      return reply.code(201).send(success(reply, { exclusion: created }));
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
      if (!(await revokeAfterExclusion(userId))) {
        return deny(reply, 502, "SESSION_REVOCATION_FAILED", "exclusion saved but open sessions could not be revoked; please retry");
      }
      return reply.code(201).send(success(reply, { exclusion: created }));
    }

    return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "type must be self_exclusion or cooling_off");
  });

  app.get("/v1/player/exclusions", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    return reply.code(200).send(success(reply, { items: await repo.listExclusions(userId) }));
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
    return reply.code(200).send(success(reply, { limits }));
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
    return reply.code(200).send(success(reply, { limits, defaults: defaults(), netLoss }));
  });

  // ---- attestations (the enforcement layer, pending a vendor) ----
  app.get("/v1/player/attestation", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    return reply.code(200).send(success(reply, { attestation: await repo.getAttestation(userId) }));
  });

  /**
   * Player-side age declaration.
   *
   * A date of birth is checked here (server-side, no DOB stored) and becomes a
   * `pending` attestation. It is deliberately NOT a `verified` one: a self-typed
   * date is not identity evidence. Play stays refused until the operator/vendor
   * callback records a verified outcome, which is what makes the existing
   * AGE_UNVERIFIED gate real rather than cosmetic.
   */
  app.post("/v1/player/age-verification", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const parsed = ageDeclarationBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "a date of birth in YYYY-MM-DD format is required");
    }
    const age = ageFromDob(parsed.data.dateOfBirth, now());
    if (age === null) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "date of birth must be a real date in the past");
    }
    if (age < env.MIN_AGE) {
      return deny(reply, 403, ERROR_CODES.FORBIDDEN, `You must be at least ${env.MIN_AGE} to use this platform.`);
    }
    const existing = await repo.getAttestation(userId);
    if (existing?.ageStatus === "verified") {
      return reply.code(200).send(success(reply, { attestation: existing }));
    }
    const attestation = await repo.setAttestation({
      userId,
      ageStatus: "pending",
      ageBand: "adult",
      kycStatus: "unverified",
      kycReference: null,
    });
    await opts.cache?.invalidate(userId);
    return reply.code(200).send(success(reply, { attestation }));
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
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.userId !== "string" || body.userId.length === 0) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId is required");
    }
    const parsed = internalAttestationBodySchema.safeParse(body);
    if (!parsed.success) {
      return deny(
        reply,
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `invalid request body (${firstField(parsed.error)})`,
      );
    }
    const attestation = await repo.setAttestation(parsed.data);
    await opts.cache?.invalidate(parsed.data.userId);
    return reply.code(200).send(success(reply, { attestation }));
  });

  /**
   * Operator-side attestation read, the counterpart of the write above.
   *
   * The admin console needs to show what is currently recorded before an
   * operator decides to change it. Service-token only, like the write: the
   * player-facing `/v1/player/attestation` stays the only route a bearer token
   * can reach, and it is scoped to the caller's own id.
   */
  app.get("/v1/internal/attestation/:userId", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const { userId } = req.params as { userId: string };
    if (!z.string().uuid().safeParse(userId).success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId must be a uuid");
    }
    return reply.code(200).send(success(reply, { attestation: await repo.getAttestation(userId) }));
  });

  // GDPR right-to-erasure: internal cascade endpoint.
  app.delete("/internal/users/:id", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const { id } = req.params as { id: string };
    await repo.deleteUser(id);
    await opts.cache?.invalidate(id);
    return reply.code(200).send(success(reply, { ok: true }));
  });

  return { app };
}

function describe(field: string, problem: string | undefined): string {
  return `${field}: ${problem ?? "invalid"}`;
}

/** the smaller of two decimal strings, as a canonical money string */
function minString(a: string, b: string): string {
  return toDecimal(a).lt(toDecimal(b)) ? a : b;
}

export { ERROR_CODES };
