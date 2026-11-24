import { registerErrorHandler, checkRateLimit } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { z } from "zod";
import { ERROR_CODES, serviceTokenOk, type ApiErrorResponse, type ApiSuccessResponse } from "@gp/shared-types";
import type { OtaEnv } from "./env.js";
import type { OtaRepository } from "./repo.js";
import { isSafeFilename, isSha256, nativeGateBlocker, resolveVersion, type VersionAnswer } from "./bundle.js";
import { createMetadataSigner, type SignedMetadata } from "./signature.js";

/**
 * The admin bodies, parsed rather than cast.
 *
 * Two coercions used to hide client mistakes in opposite directions:
 * `Boolean(body.mandatory)` turned the string "false" into a forced update for
 * every client, and `req.body?.active ? activate : deactivate` turned a missing
 * `active` field into a deactivation -- an empty PATCH body silently rolled back
 * the live bundle. Both are booleans now, and `active` is required.
 */
const registerBundleBodySchema = z.object({
  // app_bundles.version and min_native_version are varchar(32)
  version: z.string().min(1).max(32),
  filename: z.string().min(1).max(255),
  // sha-256 hex when REQUIRE_BUNDLE_CHECKSUM is on; varchar(64) regardless
  checksum: z.string().min(1).max(64),
  minNativeVersion: z.string().min(1).max(32),
  mandatory: z.boolean().optional(),
});

const setBundleActiveBodySchema = z.object({ active: z.boolean() });

function success<T>(data: T, requestId: string): ApiSuccessResponse<T> {
  return { request_id: requestId, success: true, data };
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  const requestId = String(reply.getHeader("x-request-id") ?? "");
  const body: ApiErrorResponse = { request_id: requestId, error: { code, message, ...(details ? { details } : {}) } };
  return reply.code(status).send(body);
}

export interface OtaAppDeps {
  env: OtaEnv;
  repo: OtaRepository;
}

/** The public answer gains a signature whenever there is actually a bundle to install. */
type SignedVersionAnswer = VersionAnswer & {
  nativeUpdateRequired: boolean;
  apkUrl: string;
  signature?: string;
};

export async function buildOtaService(deps: OtaAppDeps): Promise<FastifyInstance> {
  const { env, repo } = deps;
  // Fail at startup, not on the first client request, if the signing key is
  // missing, malformed or the wrong algorithm.
  const signMetadata = createMetadataSigner(env.OTA_SIGNING_PRIVATE_KEY);
  const app = Fastify({ logger: { level: env.LOG_LEVEL }, genReqId: () => randomUUID() });
  const redis = new Redis(env.REDIS_URL);
  registerErrorHandler(app as any);

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "ota");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "rate limit exceeded" } });
    }
  });

  await app.register(cors as any, { origin: env.CORS_ORIGIN.split(","), credentials: true } satisfies FastifyCorsOptions);

  app.addHook("onRequest", async (req, reply) => {
    const requestId = req.headers["x-request-id"] ?? randomUUID();
    req.headers["x-request-id"] = requestId;
    reply.header("x-request-id", requestId);
  });

  const reqId = (req: FastifyRequest): string => String(req.headers["x-request-id"] ?? "");
  const requireServiceToken = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
    }
  };

  app.get("/health", async () => ({ status: "ok", service: "ota" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.list();
      return reply.code(200).send({ status: "ready" });
    } catch {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "database unavailable");
    }
  });

  // ---- GET /v1/app/version (public: the splash screen calls this before login) ----
  app.get("/v1/app/version", async (req, reply) => {
    const q = req.query as { current?: string; native?: string };
    const current = String(q.current ?? "0.0.0");
    const native = String(q.native ?? "0.0.0");
    const bundles = await repo.list();
    const candidates = bundles.map((b) => ({
      version: b.version,
      bundleUrl: b.bundleUrl,
      checksum: b.checksum,
      mandatory: b.mandatory,
      minNativeVersion: b.minNativeVersion,
      active: b.active,
    }));
    const answer: VersionAnswer | null = resolveVersion(candidates, { current, native });
    // A newer bundle can exist and still be unusable because the APK shell is
    // too old. Surface that explicitly instead of answering a bare "no update".
    const nativeBlocker = answer ? null : nativeGateBlocker(candidates, { current, native });
    // No eligible bundle is the common case and must not look like an error:
    // the client simply keeps the bundle it already has. There is nothing to
    // sign in that case (and no bundle URL to pin).
    if (!answer) {
      return reply.code(200).send(
        success(
          {
            updateAvailable: false,
            version: current,
            bundleUrl: "",
            checksum: "",
            mandatory: false,
            nativeUpdateRequired: nativeBlocker !== null,
            apkUrl: nativeBlocker !== null ? env.APK_DOWNLOAD_URL : "",
          },
          reqId(req),
        ),
      );
    }
    const signed: SignedVersionAnswer = {
      ...answer,
      nativeUpdateRequired: false,
      apkUrl: "",
      signature: signMetadata({
        version: answer.version,
        bundleUrl: answer.bundleUrl,
        checksum: answer.checksum,
      } satisfies SignedMetadata),
    };
    return reply.code(200).send(success(signed, reqId(req)));
  });

  // ---- POST /internal/bundles (admin) ----
  app.post<{ Body: unknown }>(
    "/internal/bundles",
    { preHandler: requireServiceToken },
    async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (
        body.version == null ||
        body.filename == null ||
        body.checksum == null ||
        body.minNativeVersion == null
      ) {
        return deny(
          reply,
          400,
          ERROR_CODES.VALIDATION_ERROR,
          "version, filename, checksum and minNativeVersion are required",
        );
      }
      const parsed = registerBundleBodySchema.safeParse(body);
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path.join(".") || "body";
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, `invalid request body (${field})`);
      }
      const { version, filename, checksum, minNativeVersion, mandatory } = parsed.data;
      // the client verifies this digest before swapping, so a bad one is fatal
      if (env.REQUIRE_BUNDLE_CHECKSUM && !isSha256(checksum)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "checksum must be a SHA-256 hex digest");
      }
      if (!isSafeFilename(filename)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "filename contains unsafe characters");
      }
      if (await repo.findByVersion(version)) {
        return deny(reply, 409, ERROR_CODES.DUPLICATE, "version already registered");
      }
      const row = await repo.register({
        version,
        filename,
        checksum,
        minNativeVersion,
        mandatory: mandatory ?? false,
        bundleUrl: `${env.CDN_BASE_URL.replace(/\/$/, "")}/${filename}`,
      });
      // registered inactive on purpose: nothing reaches clients until it is
      // explicitly activated
      return reply.code(201).send(success(row, reqId(req)));
    },
  );

  // ---- PATCH /internal/bundles/:id (activate / deactivate = rollback) ----
  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/internal/bundles/:id",
    { preHandler: requireServiceToken },
    async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "id must be an integer");
      const parsed = setBundleActiveBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        // `active` is required: treating an absent field as false made an empty
        // PATCH body a silent rollback of the live bundle
        return deny(
          reply,
          400,
          ERROR_CODES.VALIDATION_ERROR,
          "invalid request body (active must be true or false)",
        );
      }
      const row = parsed.data.active ? await repo.activate(id) : await repo.deactivate(id);
      if (!row) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "bundle not found");
      return reply.code(200).send(success(row, reqId(req)));
    },
  );

  app.get("/internal/bundles", { preHandler: requireServiceToken }, async (req, reply) =>
    reply.code(200).send(success({ items: await repo.list() }, reqId(req))),
  );

  return app;
}
