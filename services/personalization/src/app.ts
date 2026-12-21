import { registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";
import { z } from "zod";

import type { PersonalizationEnv } from "./env.js";
import type { PersonalizationRepository } from "./repo.js";
import { activityEventSchema, defaultPreferences, preferencesPatchSchema } from "./schema.js";

/**
 * Personalization service.
 *
 * It stores only choices the player made and a minimal, allowlisted event
 * stream. It does not infer sensitive characteristics, does not move money,
 * does not expose another player's rows, and does not claim to run AI.
 * All player identity comes from the gateway-injected `x-user-id` header;
 * a body-supplied user id is rejected because the schemas are strict.
 */
export interface BuildOptions {
  env: PersonalizationEnv;
  repo: PersonalizationRepository;
  /** injectable for deterministic tests */
  now?: () => Date;
}

const headerString = (value: string | string[] | undefined): string | null => {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" && value.length > 0 ? value : null;
};

/** UUID check at the boundary: a malformed id must not reach Postgres. */
const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function success(reply: FastifyReply, data: unknown) {
  return reply.code(200).send({
    request_id: String(reply.getHeader("x-request-id") ?? ""),
    success: true as const,
    data,
  });
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({
    request_id: String(reply.getHeader("x-request-id") ?? ""),
    error: { code, message, ...(details ? { details } : {}) },
  });
}

const firstIssue = (error: z.ZodError): string =>
  error.issues[0]?.path.join(".") || "body";

export async function buildPersonalizationService(opts: BuildOptions) {
  const { env, repo } = opts;
  const now = opts.now ?? (() => new Date());
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  registerErrorHandler(app as any);
  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(",") });

  app.addHook("onRequest", async (req, reply) => {
    const requestId = headerString(req.headers["x-request-id"]) ?? req.id;
    reply.header("x-request-id", requestId);
  });

  const requireUser = (req: FastifyRequest, reply: FastifyReply): string | null => {
    const userId = headerString(req.headers["x-user-id"]);
    if (!userId || !isUuid(userId)) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing or invalid user context");
      return null;
    }
    return userId;
  };

  const requireService = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      void deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      return false;
    }
    return true;
  };

  app.get("/health", async () => ({ status: "ok", service: "personalization" }));

  // Kubernetes probes use /ready for every core service. A read of a fixed,
  // non-existent user proves the database round-trip works without creating a
  // row or exposing any player's preferences.
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.getPreferences("00000000-0000-0000-0000-000000000000");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---------- player surface ----------
  app.get("/v1/personalization/preferences", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const prefs = await repo.getPreferences(userId);
    // Documented defaults, not a persisted row: merely opening the screen must
    // not create an analytics profile or imply that the player chose anything.
    return success(reply, { preferences: prefs ?? defaultPreferences() });
  });

  app.patch("/v1/personalization/preferences", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const parsed = preferencesPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `invalid field: ${firstIssue(parsed.error)}`);
    }
    const preferences = await repo.savePreferences(userId, parsed.data);
    await repo.insertEvent(userId, { type: "preference_update" });
    return success(reply, { preferences });
  });

  app.delete("/v1/personalization/preferences", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    await repo.resetPreferences(userId);
    return success(reply, { reset: true });
  });

  app.post("/v1/personalization/events", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const parsed = activityEventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `invalid field: ${firstIssue(parsed.error)}`);
    }
    const since = new Date(now().getTime() - 3600_000).toISOString();
    const used = await repo.countEventsSince(userId, since);
    if (used >= env.MAX_EVENTS_PER_USER_HOUR) {
      return deny(reply, 429, ERROR_CODES.RATE_LIMITED, "activity event limit reached", { retryAfter: 3600 });
    }
    await repo.insertEvent(userId, parsed.data);
    return success(reply, { recorded: true });
  });

  /** Right-to-erasure for the data this service holds. */
  app.delete("/v1/personalization/data", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    await repo.deleteUserData(userId);
    return success(reply, { deleted: true });
  });

  // ---------- internal surface (service-to-service only) ----------
  app.get("/internal/analytics", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const raw = headerString((req.query as Record<string, unknown> | undefined)?.days as string | string[] | undefined);
    const days = raw ? Number(raw) : 30;
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "days must be an integer between 1 and 90");
    }
    return success(reply, { analytics: await repo.analytics(days) });
  });

  /** Erasure cascade from account closure (service token only). */
  app.delete("/internal/users/:userId", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const { userId } = req.params as { userId: string };
    if (!z.string().uuid().safeParse(userId).success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "userId must be a uuid");
    }
    await repo.deleteUserData(userId);
    return success(reply, { deleted: true });
  });

  /** Retention is enforced here, not left to a cron job someone forgot to add. */
  app.post("/internal/retention", async (req, reply) => {
    if (!requireService(req, reply)) return reply;
    const deleted = await repo.purgeExpired(env.EVENT_RETENTION_DAYS);
    return success(reply, { deleted, retentionDays: env.EVENT_RETENTION_DAYS });
  });

  return { app };
}
