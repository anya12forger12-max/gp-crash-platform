import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";
import type { PromotionsEnv } from "./env.js";
import type { PromotionsRepository, Promotion, Claim } from "./repo.js";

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

export interface PromotionsAppDeps {
  env: PromotionsEnv;
  repo: PromotionsRepository;
  /** optional: responsible-gaming check */
  rg?: { check(userId: string, action: string, amount?: string): Promise<{ allowed: boolean; reason?: string }> } | null;
  /** optional: wallet credit */
  wallet?: { credit(input: { userId: string; amount: string; type: string; referenceType: string; referenceId: string; idempotencyKey: string }): Promise<boolean> } | null;
  publish?: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
}

export async function buildPromotionsService(deps: PromotionsAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  const redis = new Redis(env.REDIS_URL);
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

  const requireService = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!headerString(req.headers, "x-service-token")) {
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
    if (promo.claimsCount >= promo.maxClaims) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "promotion fully claimed");
    }
    const existing = await repo.findClaimByUserAndPromo(userId, promo.id);
    if (existing) {
      return deny(reply, 409, ERROR_CODES.VALIDATION_ERROR, "already claimed");
    }
    // eligibility: check self-exclusion via responsible-gaming
    if (deps.rg) {
      const check = await deps.rg.check(userId, "deposit", promo.bonusAmount);
      if (!check.allowed) {
        return deny(reply, 403, ERROR_CODES.VALIDATION_ERROR, check.reason ?? "not eligible");
      }
    }
    const claim = await repo.createClaim({
      promotionId: promo.id,
      userId,
      claimedAt: now,
      bonusAmount: promo.bonusAmount,
      wageringProgress: "0",
      wageringTarget: String(Number(promo.bonusAmount) * promo.wageringRequirement),
      status: "active",
    });
    // credit wallet
    if (deps.wallet) {
      await deps.wallet.credit({
        userId,
        amount: promo.bonusAmount,
        type: "bonus",
        referenceType: "admin",
        referenceId: claim.id,
        idempotencyKey: `promo-claim-${claim.id}`,
      });
    }
    if (deps.publish) {
      await deps.publish("config.updated" as any, { userId, promotionId: promo.id, amount: promo.bonusAmount });
    }
    return reply.code(201).send(success({ claim }, reqId(req)));
  });

  // List my claims
  app.get("/v1/promotions/claims", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return reply;
    const claims = await repo.listClaimsByUser(userId);
    return reply.code(200).send(success({ items: claims }, reqId(req)));
  });

  // Internal: service token check endpoint (for gateway)
  app.post("/v1/internal/check", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    return reply.code(200).send(success({ ok: true }, reqId(req)));
  });

  return app;
}
