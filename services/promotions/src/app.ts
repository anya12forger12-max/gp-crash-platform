import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { ERROR_CODES, moneyMul, toMoney, serviceTokenOk } from "@gp/shared-types";
import type { PromotionsEnv } from "./env.js";
import type {
  PromotionsRepository,
  Promotion,
  NewPromotion,
  PromotionPatch,
  PromotionType,
} from "./repo.js";

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const value = headers[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}
function success<T>(data: T, requestId: string) {
  return { request_id: requestId, success: true, data };
}
function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  return reply.code(status).send({ request_id: requestId, error: { code, message, ...(details ? { details } : {}) } });
}

const PROMOTION_TYPES: PromotionType[] = ["deposit_bonus", "free_bet", "cashback"];

/** Validate an admin-supplied promotion definition. Returns an error message or null. */
function validateNewPromotion(body: unknown): { value: NewPromotion } | { error: string } {
  if (!body || typeof body !== "object") return { error: "body must be an object" };
  const b = body as Record<string, unknown>;
  const str = (k: string): string | null => (typeof b[k] === "string" && (b[k] as string).length > 0 ? (b[k] as string) : null);
  const code = str("code");
  const title = str("title");
  const type = str("type");
  const bonusAmount = str("bonusAmount");
  const startsAt = str("startsAt");
  const expiresAt = str("expiresAt");
  if (!code || !title || !type || !bonusAmount || !startsAt || !expiresAt) {
    return { error: "code, title, type, bonusAmount, startsAt and expiresAt are required" };
  }
  if (!PROMOTION_TYPES.includes(type as PromotionType)) return { error: "invalid promotion type" };
  if (!Number.isFinite(Number(bonusAmount)) || Number(bonusAmount) <= 0) return { error: "bonusAmount must be positive" };
  const maxClaims = Number(b.maxClaims);
  const wageringRequirement = Number(b.wageringRequirement ?? 0);
  if (!Number.isInteger(maxClaims) || maxClaims <= 0) return { error: "maxClaims must be a positive integer" };
  if (!Number.isFinite(wageringRequirement) || wageringRequirement < 0) {
    return { error: "wageringRequirement must be non-negative" };
  }
  if (Date.parse(expiresAt) <= Date.parse(startsAt)) return { error: "expiresAt must be after startsAt" };
  return {
    value: {
      code,
      title,
      type: type as PromotionType,
      description: str("description") ?? "",
      bonusAmount: toMoney(bonusAmount),
      wageringRequirement,
      maxClaims,
      startsAt,
      expiresAt,
      active: b.active === undefined ? true : Boolean(b.active),
    },
  };
}

export interface PromotionsAppDeps {
  env: PromotionsEnv;
  repo: PromotionsRepository;
  /** optional: responsible-gaming check */
  rg?: { check(userId: string, action: string, amount?: string): Promise<{ allowed: boolean; reason?: string }> } | null;
  /**
   * Optional wallet bonus leg. Promotions must never use the generic credit
   * route: that lands in USER_MAIN and makes a reward withdrawable. The wallet's
   * dedicated bonus route books USER_BONUS and is idempotent on rewardId, so a
   * retried claim cannot pay twice.
   */
  wallet?: { creditBonus(input: { userId: string; amount: string; rewardId: string; reason: string }): Promise<boolean> } | null;
}

export async function buildPromotionsService(deps: PromotionsAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  registerErrorHandler(app as any);
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true });

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });
  const reqId = (req: FastifyRequest): string => String(req.headers["x-request-id"] ?? "");

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return null;
    }
    return userId;
  };

  // Compare the token in constant time against the configured value. A bare
  // "header is present" check would let any caller with an arbitrary token
  // create promotions -- i.e. mint wallet liabilities -- through /internal/*.
  const requireService = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      return false;
    }
    return true;
  };

  app.get("/health", async () => ({ status: "ok", service: "promotions" }));

  // List active promotions
  app.get("/v1/promotions", async (req, reply) => {
    const userId = headerString(req.headers, "x-user-id");
    const now = new Date().toISOString();
    const promos = await repo.listActive(now);
    // annotate with claim status if user present
    const claims = userId ? await repo.listClaimsByUser(userId) : [];
    const claimedIds = new Set(claims.map((c) => c.promotionId));
    const items = promos.map((p) => ({
      ...p,
      claimed: claimedIds.has(p.id),
    }));
    return reply.code(200).send(success({ items }, reqId(req)));
  });

  // Claim a promotion
  app.post("/v1/promotions/:code/claim", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const { code } = req.params as { code: string };
    const promo = await repo.findByCode(code);
    if (!promo || !promo.active) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "promotion not found or inactive");
    }
    const now = new Date().toISOString();
    if (promo.startsAt > now || promo.expiresAt < now) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "promotion not currently available");
    }
    const existing = await repo.findClaimByUserAndPromo(userId, promo.id);
    if (existing && existing.status !== "pending") {
      return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "already claimed");
    }
    // A pending claim already consumed one slot; retrying its wallet leg must not
    // be rejected by the cap it itself filled.
    if (!existing && promo.claimsCount >= promo.maxClaims) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "promotion fully claimed");
    }
    // eligibility: check self-exclusion via responsible-gaming
    if (deps.rg) {
      const check = await deps.rg.check(userId, "deposit", promo.bonusAmount);
      if (!check.allowed) {
        return deny(reply, 403, ERROR_CODES.VALIDATION_ERROR, check.reason ?? "not eligible");
      }
    }
    // decimal.js, not a JS float: a float here would round a bonus differently
    // from the DB NUMERIC and the ledger would drift on every claim.
    let claim = existing;
    if (!claim) {
      claim = await repo.createClaim({
        promotionId: promo.id,
        userId,
        claimedAt: now,
        bonusAmount: toMoney(promo.bonusAmount),
        wageringProgress: "0",
        wageringTarget: moneyMul(promo.bonusAmount, promo.wageringRequirement),
        // The row comes first so the wallet can use its id as the idempotency
        // reference. Until the bonus leg succeeds it is not a payable reward.
        status: "pending",
      });
      // null covers both a concurrent duplicate claim and a concurrent claim
      // that filled the last slot. The repository arbitrates both under a row
      // lock; never credit a wallet for a slot we did not reserve.
      if (!claim) {
        const current = await repo.findById(promo.id);
        if (current && current.claimsCount >= current.maxClaims) {
          return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "promotion fully claimed");
        }
        return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "already claimed");
      }
    }
    if (deps.wallet) {
      const credited = await deps.wallet.creditBonus({
        userId,
        amount: claim.bonusAmount,
        rewardId: claim.id,
        reason: promo.title,
      });
      // Keep the claim pending on failure. A replay uses the same rewardId, so
      // the wallet's journal reference makes the eventual successful retry safe
      // even if the first credit actually landed and its response was lost.
      if (!credited) {
        return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "bonus credit unavailable");
      }
    }
    await repo.setClaimStatus(claim.id, "active");
    return reply.code(201).send(success({ claim: { ...claim, status: "active" } }, reqId(req)));
  });

  // List my claims
  app.get("/v1/promotions/claims", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const claims = await repo.listClaimsByUser(userId);
    return reply.code(200).send(success({ items: claims }, reqId(req)));
  });

  // ---------------------------------------------------------------------------
  // Internal admin catalogue management. Guarded by the service token: the
  // gateway's admin routes are the only intended caller, and admin-risk owns
  // the RBAC + hash-chained audit entry for each of these actions.
  // ---------------------------------------------------------------------------
  app.get("/internal/promotions", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    return reply.code(200).send(success({ items: await repo.listAll() }, reqId(req)));
  });

  app.post("/internal/promotions", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const parsed = validateNewPromotion(req.body);
    if ("error" in parsed) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, parsed.error, { details: parsed.error });
    }
    const existing = await repo.findByCode(parsed.value.code);
    if (existing) {
      return deny(reply, 409, ERROR_CODES.IDEMPOTENCY_CONFLICT, "promotion code already exists");
    }
    const promotion: Promotion = await repo.createPromotion(parsed.value);
    return reply.code(201).send(success({ promotion }, reqId(req)));
  });

  app.patch("/internal/promotions/:id", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: PromotionPatch = {};
    if (typeof body.title === "string") patch.title = body.title;
    if (typeof body.description === "string") patch.description = body.description;
    if (typeof body.active === "boolean") patch.active = body.active;
    if (body.maxClaims !== undefined) {
      const n = Number(body.maxClaims);
      if (!Number.isInteger(n) || n <= 0) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "maxClaims must be a positive integer");
      }
      patch.maxClaims = n;
    }
    if (typeof body.expiresAt === "string") patch.expiresAt = body.expiresAt;
    if (Object.keys(patch).length === 0) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "no updatable fields supplied");
    }
    const promotion = await repo.updatePromotion(id, patch);
    if (!promotion) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "promotion not found");
    return reply.code(200).send(success({ promotion }, reqId(req)));
  });

  // Internal: service token check endpoint (for gateway)
  app.post("/v1/internal/check", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    return reply.code(200).send(success({ ok: true }, reqId(req)));
  });

  return app;
}
