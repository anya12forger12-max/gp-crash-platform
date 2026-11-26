import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { ERROR_CODES, toDecimal, type ApiErrorResponse, type ApiSuccessResponse, type InternalEventType, serviceTokenOk } from "@gp/shared-types";
import type { ReferralEnv } from "./env.js";
import type { ReferralRepository } from "./repo.js";
import { buildChain, isValidCode, normaliseCode, parseTierPercents } from "./referral.js";
import type { WalletCreditClient } from "./wallet-credit.js";

declare module "fastify" {
  interface FastifyRequest {
    referral?: { userId: string };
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

export interface ReferralAppDeps {
  env: ReferralEnv;
  repo: ReferralRepository;
  publish?: (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
  /** Wallet internal client, used to move accrued commission into the balance. */
  wallet?: WalletCreditClient | null;
  /** Auth internal client, used to reject same-device self-referral. */
  auth?: { getUserIdsForDevice(deviceId: string): Promise<string[]> } | null;
  /** Public base URL used to build the shareable link / deep link. */
  publicBaseUrl?: string;
}

interface AttachDeps {
  repo: ReferralRepository;
  auth: { getUserIdsForDevice(deviceId: string): Promise<string[]> } | null;
  ladder: string[];
}

let attached: AttachDeps | null = null;

function bindAttachDeps(deps: AttachDeps): void {
  attached = deps;
}

/**
 * Map a new user's referral chain. Shared by the internal HTTP route and the
 * `user.registered` consumer so both take exactly the same decisions.
 *
 * Returns the HTTP-shaped result rather than throwing for business cases
 * (unknown code, self-referral): a mistyped code must never block a signup.
 */
export async function attachReferral(input: {
  userId?: string;
  referralCode?: string;
  deviceId?: string;
}): Promise<{ attached: boolean; reason?: string; tiers: number }> {
  const userId = input.userId;
  const rawCode = input.referralCode;
  if (!userId || !rawCode) return { attached: false, reason: "missing_input", tiers: 0 };
  const code = normaliseCode(rawCode);
  if (!isValidCode(code)) return { attached: false, reason: "invalid_code", tiers: 0 };
  const ownerId = await attached!.repo.findUserByCode(code);
  if (!ownerId) return { attached: false, reason: "unknown_code", tiers: 0 };
  if (ownerId === userId) return { attached: false, reason: "self_referral", tiers: 0 };
  // same device as the code owner = same person, so not a real referral
  if (attached?.auth && input.deviceId) {
    const users = await attached.auth.getUserIdsForDevice(input.deviceId);
    if (users.includes(ownerId)) return { attached: false, reason: "same_device", tiers: 0 };
  }
  const existing = await attached!.repo.listRelations(userId);
  if (existing.length > 0) {
    // mapping is permanent (05_SERVICE_LOGIC.md); never remap
    return { attached: false, reason: "already_referred", tiers: 0 };
  }
  const ancestors = await attached!.repo.listRelations(ownerId);
  const inserted = await attached!.repo.insertRelations(buildChain(userId, ownerId, attached!.ladder, ancestors));
  return { attached: inserted.length > 0, tiers: inserted.length };
}

export async function buildReferralService(deps: ReferralAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  const ladder = parseTierPercents(env.REFERRAL_TIER_PERCENTS, env.REFERRAL_MAX_TIERS);
  // bind the shared helper to this instance's dependencies
  bindAttachDeps({ repo, auth: deps.auth ?? null, ladder });
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  registerErrorHandler(app as any);

  await app.register(cors as any, {
    origin: env.CORS_ORIGIN.split(","),
    credentials: true,
  } satisfies FastifyCorsOptions);

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  /** Player routes are authenticated by the gateway, which injects X-User-Id. */
  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const userId = headerString(req.headers, "x-user-id");
    if (!userId) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return;
    }
    req.referral = { userId };
  };

  const reqId = (req: FastifyRequest): string => String(req.headers["x-request-id"] ?? "");

  app.get("/health", async () => ({ status: "ok", service: "referral" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.getOrCreateCode("00000000-0000-0000-0000-000000000000");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---- 02_API.md: GET /v1/referral/code ----
  app.get("/v1/referral/code", { preHandler: requireUser }, async (req, reply) => {
    const userId = req.referral!.userId;
    const row = await repo.getOrCreateCode(userId);
    const base = deps.publicBaseUrl ?? "https://app.example.com";
    return reply.code(200).send(
      success(
        {
          code: row.code,
          // both forms the prompt asks for: a tracking link for the landing
          // page, and the custom scheme the installed APK understands
          link: `${base}/?ref=${row.code}`,
          deepLink: `app://r/${row.code}`,
        },
        reqId(req),
      ),
    );
  });

  // ---- 02_API.md: GET /v1/referral/stats ----
  app.get("/v1/referral/stats", { preHandler: requireUser }, async (req, reply) => {
    const userId = req.referral!.userId;
    const tiers = await repo.tierStatsFor(userId);
    const pending = await repo.sumUncredited(userId);
    // Decimal, never float: tier earnings arrive as exact NUMERIC text and a
    // float sum rounds the wrong way in the 1e-8 digit at large aggregates
    // (measured: float diverges from the exact sum at >= 1e7 total earned).
    const totalEarned = tiers.reduce((acc, t) => acc.plus(toDecimal(t.earned)), new Decimal(0));
    return reply.code(200).send(
      success(
        {
          tiers: tiers.map((t) => ({
            tierLevel: t.tierLevel,
            referredCount: t.count,
            commissionPercent: t.commissionPercent,
            earned: t.earned,
          })),
          totalEarned: totalEarned.toFixed(8),
          // not yet moved into the spendable balance
          pendingClaim: pending,
        },
        reqId(req),
      ),
    );
  });

  // ---- 02_API.md: GET /v1/referral/commissions ----
  app.get("/v1/referral/commissions", { preHandler: requireUser }, async (req, reply) => {
    const userId = req.referral!.userId;
    const query = req.query as { limit?: string; offset?: string };
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 20) || 20));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const [rows, total] = await Promise.all([
      repo.listCommissions(userId, limit, offset),
      repo.countCommissions(userId),
    ]);
    return reply.code(200).send(
      success(
        {
          items: rows.map((r) => ({
            id: r.id,
            tierLevel: r.tierLevel,
            amount: r.amount,
            credited: r.credited,
            referredId: r.referredId,
            createdAt: r.createdAt,
          })),
          total,
          limit,
          offset,
        },
        reqId(req),
      ),
    );
  });

  // ---- claim: move accrued commission into the spendable balance ----
  app.post("/v1/referral/claim", { preHandler: requireUser }, async (req, reply) => {
    const userId = req.referral!.userId;
    if (!deps.wallet) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet service not configured");
    }
    // Claim the rows under a row lock before paying. The old code summed a
    // user-scoped pending balance but then selected from a *global* oldest-1000
    // window, so a busy referral backlog could make a payable user permanently
    // see "nothing to claim". It also shared no idempotency key with the batch
    // timer, allowing the same commission to be paid by both paths.
    const { rows: mine, creditKey } = await repo.claimUncreditedForReferrer(userId, 1000);
    if (mine.length === 0) {
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "nothing to claim");
    }

    /**
     * The total, summed the way this codebase requires money to be summed.
     * Decimal.js is mandatory here: three 8-decimal commissions that sum to
     * 266666666.66666666 produced 266666666.66666669 under JS floats.
     */
    const total = mine.reduce((acc, r) => acc.plus(toDecimal(r.amount)), new Decimal(0));
    if (total.lte(0)) {
      await repo.releaseClaimedCommissions(mine.map((r) => r.id), creditKey);
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "nothing to claim");
    }

    const outcome = await deps.wallet.credit({
      userId,
      amount: total.toFixed(8),
      type: "referral_commission",
      referenceType: "referral",
      referenceId: userId,
      idempotencyKey: creditKey,
    });
    if (outcome === "credited") {
      await repo.markCredited(mine.map((r) => r.id), creditKey);
      return reply.code(200).send(success({ claimed: total.toFixed(8), count: mine.length }, reqId(req)));
    }
    if (outcome === "ambiguous") {
      // The wallet may have committed under `creditKey` before the response was
      // lost. Keep the key: once the retry window passes, claimUncreditedForReferrer
      // replays this exact set/key even if a new commission has arrived meanwhile.
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet credit outcome unknown");
    }
    // A definite refusal moved no money, so release the rows for a later retry.
    await repo.releaseClaimedCommissions(mine.map((r) => r.id), creditKey);
    return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "wallet rejected the credit");
  });

  // ---- internal: auth asks us to map relations on registration ----
  app.post<{ Body: { userId?: string; referralCode?: string; deviceId?: string } }>(
    "/internal/referrals/attach",
    async (req, reply) => {
      if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
        return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      }
      const body = req.body ?? {};
      if (!body.userId || !body.referralCode) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId and referralCode are required");
      }
      const result = await attachReferral(body);
      return reply.code(200).send(success(result, reqId(req)));
    },
  );


  return app;
}
