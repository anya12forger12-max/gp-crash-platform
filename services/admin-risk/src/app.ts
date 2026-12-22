import { canonicalClientIp, parseTrustedProxies, registerErrorHandler } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { z } from "zod";
import { EventBus } from "@gp/event-bus";
import { operatorBridgeEnabled } from "@gp/config";
import type { InternalEventType } from "@gp/shared-types";
import { ERROR_CODES, idSchema, operatorLaunchBodySchema, serviceTokenOk, toDecimal } from "@gp/shared-types";
import type { AdminRiskEnv } from "./env.js";
import type { AdminRiskRepository, RiskFlagRow, RiskFlagStatus } from "./repo.js";
import { createOperatorLaunch } from "./operator.js";
import { totp, verifyTotp } from "./totp.js";
import { mintAdminToken, verifyAdminToken, type AdminRole } from "./tokens.js";

export interface AdminAppBuildOptions {
  env: AdminRiskEnv;
  repo: AdminRiskRepository;
  redis: Redis;
  bus?: EventBus;
  publish?: (type: InternalEventType, payload: Record<string, unknown>) => Promise<unknown>;
  /**
   * Outbound fetch for the internal peer clients. Injectable for the same reason
   * the gateway's proxy is: the admin suite must exercise the proxy seams without
   * a live support service, and the graceful-failure behaviour must not be
   * weakened to accommodate the tests.
   */
  fetchImpl?: typeof fetch;
}

export interface HttpAdapter {
  get<T = unknown>(path: string, query?: Record<string, string>): Promise<T | null>;
  post<T = unknown>(path: string, body?: unknown): Promise<T | null>;
  patch<T = unknown>(path: string, body?: unknown): Promise<T | null>;
}

function deny(reply: FastifyReply, status: number, code: string, message: string, details?: unknown): FastifyReply {
  return reply.code(status).send({ request_id: "", error: { code, message, ...(details ? { details } : {}) } });
}

function pub(reply: FastifyReply, data: object): FastifyReply {
  return reply.code(200).send({ request_id: "", success: true, data });
}

const ROLE_LEVELS: Record<AdminRole, number> = { superadmin: 4, finance: 3, risk: 2, support: 1 };

/** FinanceManager authority stops at 5000; larger withdrawals need SuperAdmin. */
const FINANCE_WITHDRAWAL_LIMIT = 5000;

function clientIp(
  req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } },
  trustedProxies: string[],
): string {
  return canonicalClientIp(req.headers, req.socket?.remoteAddress, trustedProxies);
}

function clientUa(req: { headers: Record<string, unknown> }): string {
  const ua = req.headers["user-agent"];
  return typeof ua === "string" ? ua : "unknown";
}

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const v = headers[name];
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Operator-only outbox reads use the shared cursor contract from 00_shared_contracts.md. */
const operatorOutboxQuerySchema = z.object({
  status: z.enum(["pending", "delivered", "dead"]).optional(),
  cursor: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export async function buildAdminService(opts: AdminAppBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis } = opts;
  const trustedProxies = parseTrustedProxies(env.TRUSTED_PROXY_IPS);
  const publish = opts.publish ?? ((type: InternalEventType, payload: Record<string, unknown>) => new EventBus(env.REDIS_URL).publish(type, payload));
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app);

  const authApi = new AuthInternalClient(env.AUTH_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch);
  const walletApi = env.WALLET_URL ? new WalletInternalClient(env.WALLET_URL, env.SERVICE_TOKEN) : null;
  const gameApi = env.GAME_URL ? new GameInternalClient(env.GAME_URL, env.SERVICE_TOKEN) : null;
  const paymentApi = env.PAYMENT_URL ? new PaymentInternalClient(env.PAYMENT_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch) : null;
  const otaApi = env.OTA_URL ? new OtaInternalClient(env.OTA_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch) : null;
  const supportApi = env.SUPPORT_URL ? new SupportInternalClient(env.SUPPORT_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch) : null;
  const personalizationApi = env.PERSONALIZATION_URL
    ? new PersonalizationInternalClient(env.PERSONALIZATION_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch)
    : null;
  const responsibleGamingApi = env.RESPONSIBLE_GAMING_URL
    ? new ResponsibleGamingInternalClient(env.RESPONSIBLE_GAMING_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch)
    : null;

  /**
   * Append to the hash-chained audit trail.
   *
   * `required: true` (every state-changing action) re-throws so the route fails:
   * a financial action that cannot be recorded must never be reported as a
   * success, because the trail is the only evidence it happened. Read actions
   * pass `required: false` and only log — losing a read record must not take the
   * admin console down. Note the side effect has already been applied when this
   * throws, so the 500 tells the operator the action took effect but could not
   * be recorded, rather than inviting a blind retry.
   */
  const audit = async (adminId: string, ip: string, ua: string, input: {
    action: string;
    targetResource: string;
    targetId?: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    required?: boolean;
  }): Promise<void> => {
    const { required = false, ...row } = input;
    try {
      await repo.audit({ adminId, ipAddress: ip, userAgent: ua, ...row });
    } catch (err) {
      app.log.error({ err, action: input.action, adminId }, "audit write failed");
      if (required) throw err;
    }
  };

  // ---------- Auth helpers ----------
  const bearerToken = (req: { headers: Record<string, unknown> }): string | null => {
    const h = headerString(req.headers, "authorization");
    if (!h || !h.startsWith("Bearer ")) return null;
    const t = h.slice("Bearer ".length).trim();
    return t.length > 0 ? t : null;
  };

  const requireRole = (roles: AdminRole[] | "all") => async (req: { headers: Record<string, unknown> }, reply: FastifyReply) => {
    const token = bearerToken(req);
    if (!token) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
    const result = verifyAdminToken(env.ADMIN_JWT_SECRET, token, clientIp(req, trustedProxies), clientUa(req));
    if (!result.ok) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, result.reason);
    // Tokens minted by this service carry a jti and a Redis session key. A
    // logout deletes that key, so a copied token cannot outlive the session.
    if (result.jti) {
      const live = await redis.get(`admin:session:${result.jti}`).catch(() => null);
      if (live !== result.adminId) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "admin session is no longer active");
    }
    const caretaker = await repo.findById(result.adminId);
    if (!caretaker || !caretaker.active) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "admin account inactive");
    if (roles !== "all" && !roles.includes(caretaker.role)) {
      return deny(reply, 403, ERROR_CODES.FORBIDDEN, "insufficient role for this operation");
    }
    (req.headers as Record<string, unknown>)["x-admin"] = JSON.stringify({
      id: caretaker.id,
      role: caretaker.role,
      ip: clientIp(req, trustedProxies),
      ua: clientUa(req),
      jti: result.jti ?? null,
    });
    return undefined;
  };

  const adminOf = (req: { headers: Record<string, unknown> }): { id: string; role: AdminRole; ip: string; ua: string; jti?: string | null } => {
    const raw = req.headers["x-admin"];
    return typeof raw === "string"
      ? (JSON.parse(raw) as { id: string; role: AdminRole; ip: string; ua: string; jti?: string | null })
      : { id: "unknown", role: "support" as AdminRole, ip: "unknown", ua: "unknown" };
  };

  /**
   * A support agent's queue is scoped to tickets assigned to them (or to the
   * unassigned queue). Risk and superadmin retain the whole queue. Role checks
   * alone are not access control: a `support` token must not let one agent read
   * another agent's ticket just because both share a role.
   */
  const ticketInScope = (
    admin: ReturnType<typeof adminOf>,
    ticket: unknown,
  ): boolean => {
    if (admin.role !== "support") return true;
    const assigned = (ticket as { assignedAdminId?: string | null } | undefined)?.assignedAdminId ?? null;
    return assigned === null || assigned === undefined || assigned === admin.id;
  };

  /**
   * Step-up authentication for actions that move money or change what software
   * every client runs. A 15-minute JWT proves the operator logged in once; it
   * does not prove the person at the keyboard still holds their TOTP device.
   */
  const requireStepUp = async (req: FastifyRequest, reply: FastifyReply, adminId: string): Promise<boolean> => {
    const failKey = `admin:totp:fail:${adminId}`;
    const MAX_STEP_UP_FAILURES = 5;

    const fail = async (status: number, message: string, countFailure = true): Promise<boolean> => {
      if (countFailure) {
        const failures = await redis.incr(failKey);
        if (failures === 1) await redis.pexpire(failKey, 15 * 60 * 1000);
      }
      await audit(adminId, clientIp(req, trustedProxies), clientUa(req), {
        action: "STEP_UP_FAILED", required: false,
        targetResource: "admin", targetId: adminId,
      });
      deny(reply, status, status === 429 ? ERROR_CODES.RATE_LIMITED : ERROR_CODES.INVALID_OTP, message);
      return false;
    };

    // Read the budget without consuming it. Incrementing before validation
    // penalised every successful step-up, so a series of valid codes could hit
    // the lockout before any of them ever counted as a failure. Only the branches
    // below (missing/malformed/invalid/replayed codes) spend the budget.
    const failures = Number(await redis.get(failKey) ?? "0");
    if (failures >= MAX_STEP_UP_FAILURES) return fail(429, "too many failed step-up codes", false);

    const admin = await repo.findById(adminId);
    const code = headerString(req.headers, "x-totp") ?? (req.body as { totp?: string } | undefined)?.totp;
    const nowMs = Date.now();
    // A code valid in the ±1 step window can be replayed for up to 90 seconds.
    // Record the exact step that matched and reject that step (or an older one)
    // on every later critical action: step-up must be one-time, not a reusable
    // bearer credential.
    const offset = admin?.totpSecret && typeof code === "string"
      ? [-1, 0, 1].find((o) => totp(admin.totpSecret!, nowMs, o) === code)
      : undefined;
    if (offset === undefined || !admin?.totpSecret || !verifyTotp(admin.totpSecret, code!, { nowMs })) {
      return fail(401, "a valid TOTP code is required for this action");
    }
    const step = Math.floor(nowMs / 30_000) + offset;
    const usedKey = `admin:totp:used:${adminId}`;
    const last = await redis.get(usedKey);
    if (last !== null && Number(last) >= step) return fail(401, "this TOTP code was already used");
    await redis.set(usedKey, String(step), "PX", 90_000);
    await redis.del(failKey);
    return true;
  };

  // ---------- Public: login ----------
  app.post<{ Body: { email?: string; password?: string; totp?: string } }>("/v1/admin/auth/login", async (req, reply) => {
    const { email, password, totp } = req.body ?? {};
    if (!email || !password || !totp) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "email, password and totp are required");
    }
    const caretaker = await repo.findByEmail(email.toLowerCase().trim());
    if (!caretaker || !caretaker.active) {
      return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "invalid credentials");
    }
    const ok = await bcrypt.compare(password, caretaker.passwordHash);
    if (!ok) return deny(reply, 401, ERROR_CODES.INVALID_CREDENTIALS, "invalid credentials");
    if (!caretaker.totpSecret || !verifyTotp(caretaker.totpSecret, totp)) {
      return deny(reply, 401, ERROR_CODES.INVALID_OTP, "invalid TOTP code");
    }
    const ip = clientIp(req, trustedProxies);
    const ua = clientUa(req);
    const jti = randomUUID();
    const token = mintAdminToken(env.ADMIN_JWT_SECRET, { adminId: caretaker.id, role: caretaker.role, ip, userAgent: ua, jti }, env.ADMIN_JWT_TTL_MS);
    await redis.set(`admin:session:${jti}`, caretaker.id, "PX", env.ADMIN_JWT_TTL_MS);
    // Deliberately not `required`: an audit-table outage must not lock every
    // operator out of the console. An unrecorded login cannot cause an
    // unrecorded money movement, because every state-changing route below is
    // `required` and fails closed.
    await audit(caretaker.id, ip, ua, { action: "ADMIN_LOGIN", targetResource: "admin", targetId: caretaker.id });

    return pub(reply, {
      token,
      tokenType: "Bearer",
      expiresInMs: env.ADMIN_JWT_TTL_MS,
      admin: { id: caretaker.id, email: caretaker.email, role: caretaker.role },
    });
  });

  // ---------- Public: logout (revoke this admin session) ----------
  app.post("/v1/admin/auth/logout", { preHandler: requireRole("all") }, async (req, reply) => {
    const admin = adminOf(req);
    if (admin.jti) await redis.del(`admin:session:${admin.jti}`);
    await audit(admin.id, admin.ip, admin.ua, {
      action: "ADMIN_LOGOUT", required: false,
      targetResource: "admin", targetId: admin.id,
    });
    return pub(reply, { ok: true });
  });

  // ---------- Dashboard ----------
  app.get("/v1/admin/dashboard", { preHandler: requireRole("all") }, async (req, reply) => {
    const admin = adminOf(req);
    const live = gameApi ? await gameApi.getLiveStats() : null;
    const liveBets = live?.roundId && gameApi ? await gameApi.countRoundBets(live.roundId).catch(() => null) : null;
    return pub(reply, {
      activeUsers: null,                            // active-user count aggregates in realtime (not yet built)
      onlineSockets: null,                          // realtime service (not yet built) owns socket counts
      liveBets,
      currentRound: live?.roundId ?? null,
      totalExposure: live?.totalExposure ?? null,
      depositsToday: null,                          // payment service (not yet built) owns deposits
      withdrawalsToday: null,
      auditedAt: new Date().toISOString(),
      actingAdmin: admin.role,
    });
  });

  // ---------- Exposure ----------
  app.get("/v1/admin/exposure", { preHandler: requireRole(["risk", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const live = gameApi ? await gameApi.getLiveStats() : null;
    const roundId = live?.roundId ?? null;
    if (!roundId) return pub(reply, { roundId: null, totalExposure: "0", activeBets: 0 });
    let running = "0";
    let bets = 0;
    if (gameApi) {
      const e = await gameApi.getRoundExposure(roundId);
      if (e !== null) running = e;
      const c = await gameApi.countRoundBets(roundId);
      if (c !== null) bets = c;
    }
    await audit(admin.id, admin.ip, admin.ua, { action: "EXPOSURE_VIEW", targetResource: "exposure", targetId: roundId });
    return pub(reply, { roundId, totalExposure: running, activeBets: bets, liveExposure: live?.totalExposure ?? null });
  });

  // ---------- Withdrawals (finance) ----------
  app.get("/v1/admin/withdrawals", { preHandler: requireRole(["finance", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const status = (req.query as { status?: string }).status ?? "pending";
    if (!paymentApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service not configured");
    const w = await paymentApi.listWithdrawals(status);
    if (!w) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "WITHDRAWAL_LIST", targetResource: "withdrawal" });
    return pub(reply, { items: w });
  });

  app.post("/v1/admin/withdrawals/:id/approve", { preHandler: requireRole(["finance", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    if (!paymentApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service not configured");
    const before = await paymentApi.getWithdrawal(id);
    // This handler serves both approvals of the dual-control flow. Checking
    // only the role let two finance admins push any amount, including one well
    // above their authority, to `approved` without a superadmin. Refuse an
    // unreadable amount too: an operator must never approve what we cannot
    // compare against the limit.
    let amount: ReturnType<typeof toDecimal> | null = null;
    try {
      if (typeof before?.amount === "string" || typeof before?.amount === "number") {
        const parsed = toDecimal(before.amount as string | number);
        if (parsed.isFinite() && parsed.gt(0)) amount = parsed;
      }
    } catch {
      // Invalid amounts stay unapproved.
    }
    if (admin.role !== "superadmin" && (!amount || amount.gt(FINANCE_WITHDRAWAL_LIMIT))) {
      return deny(reply, 403, ERROR_CODES.FORBIDDEN, "withdrawals above 5000 require superadmin approval");
    }
    const res = await paymentApi.approveWithdrawal(id, admin.id);
    if (!res) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service approval failed");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "WITHDRAWAL_APPROVAL", required: true,
      targetResource: "withdrawal",
      targetId: id,
      beforeState: before,
      afterState: { decision: "approved", adminId: admin.id },
    });
    await publish("withdrawal.reviewed", { paymentId: id, decision: "approved", adminId: admin.id });
    return pub(reply, { id, decision: "approved" });
  });

  app.post("/v1/admin/withdrawals/:id/reject", { preHandler: requireRole(["finance", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    if (!paymentApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service not configured");
    const before = await paymentApi.getWithdrawal(id);
    const res = await paymentApi.rejectWithdrawal(id, admin.id);
    if (!res) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service rejection failed");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "WITHDRAWAL_REJECT", required: true,
      targetResource: "withdrawal",
      targetId: id,
      beforeState: before,
      afterState: { decision: "rejected", adminId: admin.id },
    });
    await publish("withdrawal.reviewed", { paymentId: id, decision: "rejected", adminId: admin.id });
    return pub(reply, { id, decision: "rejected" });
  });

  // ---------- Risk flags ----------
  app.get("/v1/admin/risk/flags", { preHandler: requireRole(["risk", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const q = req.query as { status?: string; type?: string; limit?: string };
    const flags = await repo.listFlags({
      status: (q.status as RiskFlagStatus) ?? undefined,
      type: (q.type as RiskFlagRow["type"]) ?? undefined,
      limit: Math.min(Math.max(Number(q.limit ?? 50), 1), 200),
    });
    await audit(admin.id, admin.ip, admin.ua, { action: "RISK_FLAGS_LIST", targetResource: "risk_flag" });
    return pub(reply, { flags });
  });

  app.patch<{ Params: { id: string }; Body: { status?: string } }>("/v1/admin/risk/flags/:id", { preHandler: requireRole(["risk", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const status = (req.body ?? {}).status;
    if (status !== "reviewed" && status !== "dismissed") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be reviewed or dismissed");
    }
    const before = await repo.getFlag(id);
    if (!before) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "flag not found");
    const updated = await repo.setFlagStatus(id, status, admin.id);
    await audit(admin.id, admin.ip, admin.ua, {
      action: "RISK_FLAG_UPDATE", required: true,
      targetResource: "risk_flag",
      targetId: id,
      beforeState: { status: before.status },
      afterState: { status },
    });
    return pub(reply, { flag: updated });
  });

  // ---------- Users (support/risk) ----------
  app.get("/v1/admin/users/:id", { preHandler: requireRole(["support", "risk", "finance", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const [user, devices, wallet] = await Promise.all([
      authApi.getUser(id),
      authApi.getUserDevices(id),
      walletApi?.getWallet(id).catch(() => null) ?? null,
    ]);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    await audit(admin.id, admin.ip, admin.ua, { action: "USER_VIEW", targetResource: "user", targetId: id });
    return pub(reply, { user, devices: devices ?? [], wallet: wallet ?? null, bets: null, payments: null });
  });

  app.patch<{ Params: { id: string }; Body: { status?: string } }>("/v1/admin/users/:id/status", { preHandler: requireRole(["risk", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const status = (req.body ?? {}).status;
    if (status !== "active" && status !== "suspended") {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "status must be active or suspended");
    }
    const user = await authApi.getUser(id);
    if (!user) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "user not found");
    const ok = await authApi.setUserStatus(id, status);
    if (!ok) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "auth service failed to update user status");
    await audit(admin.id, admin.ip, admin.ua, {
      action: status === "suspended" ? "USER_BAN" : "USER_UNBAN", required: true,
      targetResource: "user",
      targetId: id,
      beforeState: { status: user.status },
      afterState: { status },
    });
    return pub(reply, { id, status });
  });

  app.post("/v1/admin/users/:id/logout-all", { preHandler: requireRole(["risk", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const ok = await authApi.logoutAll(id);
    if (!ok) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "auth service failed to revoke sessions");
    await audit(admin.id, admin.ip, admin.ua, { action: "USER_LOGOUT_ALL", required: true, targetResource: "user", targetId: id });
    return pub(reply, { id, ok: true });
  });

  // ---------- Age / KYC attestation (operator path, vendor pending) ----------
  //
  // The player-side declaration (`POST /v1/player/age-verification`) only ever
  // records a `pending` attestation: a self-typed date of birth is not identity
  // evidence. Until an age-verification vendor is contracted (TODO_HUMAN B4),
  // an operator records the OUTCOME of whatever check was performed, and the
  // platform's existing AGE_UNVERIFIED gate starts or stops refusing play.
  // Both routes are RBAC-scoped, step-up protected for the write, and audited.
  const ATTESTATION_ROLES: AdminRole[] = ["risk", "superadmin"];

  app.get("/v1/admin/users/:id/attestation", { preHandler: requireRole([...ATTESTATION_ROLES, "support"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!responsibleGamingApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming service not configured");
    const result = await responsibleGamingApi.getAttestation(id);
    if (result === null) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming service failed");
    await audit(admin.id, admin.ip, admin.ua, { action: "AGE_ATTESTATION_VIEW", targetResource: "user", targetId: id });
    return pub(reply, { attestation: result.attestation });
  });

  app.post<{ Params: { id: string }; Body: { ageStatus?: string; kycStatus?: string; kycReference?: string } }>(
    "/v1/admin/users/:id/attestation",
    { preHandler: requireRole(ATTESTATION_ROLES) },
    async (req, reply) => {
      const admin = adminOf(req);
      const { id } = req.params as { id: string };
      if (!(await requireStepUp(req, reply, admin.id))) return reply;
      if (!responsibleGamingApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming service not configured");
      const body = req.body ?? {};
      if (body.ageStatus !== "verified" && body.ageStatus !== "rejected") {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "ageStatus must be verified or rejected");
      }
      if (body.kycStatus !== undefined && !["unverified", "pending", "verified", "rejected"].includes(body.kycStatus)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "kycStatus is invalid");
      }
      if (body.kycReference !== undefined && (body.kycReference.length < 1 || body.kycReference.length > 128)) {
        return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "kycReference must be 1-128 characters");
      }
      const before = await responsibleGamingApi.getAttestation(id);
      const attestation = await responsibleGamingApi.setAttestation(id, {
        ageStatus: body.ageStatus,
        ...(body.kycStatus !== undefined ? { kycStatus: body.kycStatus } : {}),
        ...(body.kycReference !== undefined ? { kycReference: body.kycReference } : {}),
      });
      if (attestation === null) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "responsible gaming service failed to record the attestation");
      await audit(admin.id, admin.ip, admin.ua, {
        action: "AGE_ATTESTATION_SET", required: true,
        targetResource: "user",
        targetId: id,
        beforeState: before?.attestation ? { ageStatus: before.attestation.ageStatus, kycStatus: before.attestation.kycStatus } : null,
        afterState: { ageStatus: attestation.ageStatus, kycStatus: attestation.kycStatus, kycReference: attestation.kycReference },
      });
      return pub(reply, { attestation });
    },
  );

  // ---------- Support tickets (proxied to the support service) ----------
  //
  // The support service owns the ticket state machine (open -> pending on agent
  // reply, resolve requires a note, escalation ladder, view justification). This
  // is the operator entry point the admin console calls: admin-risk authenticates
  // the admin JWT and enforces the RBAC family here, then forwards to the
  // support service's /internal/* routes with the service token — the same shape
  // as every other peer proxy, so the support service re-checks the agent identity
  // (justification-gated views, closed-ticket replies) rather than trusting the
  // caller to have done it.
  const TICKET_AGENT_ROLES: AdminRole[] = ["support", "risk", "superadmin"];

  /**
   * Read the ticket before acting on it so scope can be enforced here, not just
   * in the retired support service. Mutations also require a fresh TOTP: the
   * 15-minute login token does not prove the operator is still at the keyboard.
   */
  const scopedTicket = async (
    req: FastifyRequest,
    reply: FastifyReply,
    id: string,
    admin: ReturnType<typeof adminOf>,
    stepUpRequired: boolean,
  ): Promise<boolean> => {
    if (!supportApi) {
      deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
      return false;
    }
    const found = await supportApi.getTicket(id);
    if (!found) {
      deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
      return false;
    }
    if (!ticketInScope(admin, found.ticket)) {
      await audit(admin.id, admin.ip, admin.ua, {
        action: "SUPPORT_TICKET_SCOPE_DENIED", required: true,
        targetResource: "support_ticket", targetId: id,
        afterState: { role: admin.role, assignedAdminId: (found.ticket as { assignedAdminId?: string | null })?.assignedAdminId ?? null },
      });
      deny(reply, 403, ERROR_CODES.FORBIDDEN, "ticket is assigned to another support agent");
      return false;
    }
    if (stepUpRequired && !(await requireStepUp(req, reply, admin.id))) return false;
    return true;
  };

  app.get("/v1/admin/support/tickets", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const q = req.query as { status?: string; priority?: string; limit?: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const listed = await supportApi.listTickets({
      status: q.status,
      priority: q.priority,
      limit: Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200),
    });
    if (!listed) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    const tickets = listed.tickets.filter((t) => ticketInScope(admin, t));
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_LIST", targetResource: "support_ticket",
      afterState: { scope: admin.role, returned: tickets.length },
    });
    return pub(reply, { tickets });
  });

  app.get("/v1/admin/support/tickets/:id", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await scopedTicket(req, reply, id, admin, false))) return reply;
    const found = (await supportApi!.getTicket(id))!;
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_VIEW", targetResource: "support_ticket", targetId: id });
    return pub(reply, found);
  });

  app.post("/v1/admin/support/tickets/:id/view", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const parsed = (req.body ?? {}) as { justification?: string };
    const justification = parsed.justification?.trim() ?? "";
    if (justification.length < 8) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "a justification of at least 8 characters is required to open a ticket");
    }
    if (!(await scopedTicket(req, reply, id, admin, false))) return reply;
    const viewed = await supportApi!.viewTicket(id, justification);
    if (!viewed) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_VIEW", targetResource: "support_ticket", targetId: id,
      afterState: { justification },
    });
    return pub(reply, viewed);
  });

  app.post("/v1/admin/support/tickets/:id/reply", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await scopedTicket(req, reply, id, admin, true))) return reply;
    const parsed = (req.body ?? {}) as { body?: string };
    const replied = await supportApi!.addReply(id, parsed.body ?? "");
    if (!replied) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_REPLY", required: true, targetResource: "support_ticket", targetId: id,
      afterState: { scope: admin.role, length: String(parsed.body ?? "").length },
    });
    return pub(reply, replied);
  });

  app.post("/v1/admin/support/tickets/:id/assign", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await scopedTicket(req, reply, id, admin, true))) return reply;
    const parsed = (req.body ?? {}) as { adminId?: string };
    const assigned = await supportApi!.assignTicket(id, parsed.adminId ?? "");
    if (!assigned) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_ASSIGN", required: true, targetResource: "support_ticket", targetId: id,
      afterState: { scope: admin.role, assignedAdminId: parsed.adminId ?? null },
    });
    return pub(reply, assigned);
  });

  app.patch("/v1/admin/support/tickets/:id/status", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await scopedTicket(req, reply, id, admin, true))) return reply;
    const parsed = (req.body ?? {}) as { status?: string; resolutionNote?: string };
    const changed = await supportApi!.changeStatus(id, parsed.status ?? "", parsed.resolutionNote ?? "");
    if (!changed) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_STATUS", required: true, targetResource: "support_ticket", targetId: id,
      afterState: { scope: admin.role, status: parsed.status ?? "" },
    });
    return pub(reply, changed);
  });

  app.post("/v1/admin/support/tickets/:id/escalate", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await scopedTicket(req, reply, id, admin, true))) return reply;
    const escalated = await supportApi!.escalateTicket(id, (req.body as { note?: string } | undefined)?.note ?? "");
    if (!escalated) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "SUPPORT_TICKET_ESCALATE", required: true, targetResource: "support_ticket", targetId: id,
      afterState: { scope: admin.role },
    });
    return pub(reply, escalated);
  });

  // ---------- Personalization analytics (superadmin only) ----------
  // Aggregate counts only. The frontend must label these as live backend data,
  // never as an estimate, a demo set, or an AI-generated insight.
  app.get("/v1/admin/personalization/analytics", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    if (!personalizationApi) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "personalization service not configured");
    }
    const rawDays = (req.query as { days?: string } | undefined)?.days;
    const days = rawDays ? Number(rawDays) : 30;
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "days must be an integer between 1 and 90");
    }
    const analytics = await personalizationApi.analytics(days);
    if (!analytics) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "personalization service unreachable");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "PERSONALIZATION_ANALYTICS_VIEW", targetResource: "personalization_analytics",
    });
    return pub(reply, { analytics, source: "live-backend", kind: "aggregated" });
  });

  // ---------- Config (superadmin) ----------
  app.get("/v1/admin/config", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const entries = await repo.listConfig();
    await audit(admin.id, admin.ip, admin.ua, { action: "CONFIG_VIEW", targetResource: "config" });
    return pub(reply, { config: Object.fromEntries(entries.map((e) => [e.key, e.value])) });
  });

  app.patch<{ Params: { key: string }; Body: { value?: unknown } }>("/v1/admin/config/:key", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { key } = req.params as { key: string };
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(key)) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid config key");
    if (!("value" in (req.body ?? {}))) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "value is required");
    const value = (req.body as { value?: unknown }).value;
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    const before = await repo.getConfig(key);
    await repo.setConfig({ key, value, updatedBy: admin.id });
    await audit(admin.id, admin.ip, admin.ua, {
      action: "CONFIG_CHANGE", required: true,
      targetResource: "config",
      targetId: key,
      beforeState: before == null ? null : { value: before },
      afterState: { value },
    });
    await publish("config.updated", { key, value });
    return pub(reply, { key, value });
  });

  // ---------- OTA bundles (superadmin) ----------
  app.get("/v1/admin/bundles", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    if (!otaApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service not configured");
    const bundles = await otaApi.listBundles();
    if (bundles === null) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "BUNDLE_LIST", targetResource: "bundle" });
    // OTA already returns `data: { items }`. Re-wrapping it left the admin page
    // reading `r.items === undefined` and stuck on its loading skeleton.
    return pub(reply, bundles);
  });

  app.post("/v1/admin/bundles", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    if (!otaApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service not configured");
    const { bundle } = (req.body ?? {}) as { bundle?: unknown };
    if (bundle === undefined) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "bundle payload is required");
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    const ok = await otaApi.publishBundle(bundle);
    if (!ok) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service failed to register bundle");
    await audit(admin.id, admin.ip, admin.ua, { action: "BUNDLE_PUBLISH", required: true, targetResource: "bundle", afterState: { bundle: typeof bundle === "object" ? bundle : { _raw: true } } });
    return pub(reply, { ok: true });
  });

  app.patch("/v1/admin/bundles/:id", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    const { active } = (req.body ?? {}) as { active?: boolean };
    if (typeof active !== "boolean") return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "active must be a boolean");
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    if (!otaApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service not configured");
    const ok = await otaApi.setBundleActive(id, active);
    if (!ok) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service failed to update bundle");
    await audit(admin.id, admin.ip, admin.ua, {
      action: active ? "BUNDLE_ACTIVATE" : "BUNDLE_DEACTIVATE", required: true,
      targetResource: "bundle",
      targetId: id,
      afterState: { active },
    });
    return pub(reply, { id, active });
  });

  // ---------- Audit log (oversight, naturally superadmin) ----------
  app.get("/v1/admin/audit-log", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit ?? 50), 1), 500);
    const entries = await repo.listAudit(limit);
    await audit(admin.id, admin.ip, admin.ua, { action: "AUDIT_VIEW", targetResource: "audit_log" });
    return pub(reply, { entries });
  });

  // ---------- Opt-in operator bridge (17_OPERATOR_INTEGRATION.md) ----------
  app.post("/v1/operator/launch", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    }
    if (!operatorBridgeEnabled(env)) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "operator bridge is disabled");
    }
    const parsed = operatorLaunchBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid launch request", parsed.error.flatten());
    }
    if (!parsed.data.returnUrl || parsed.data.returnUrl !== env.OPERATOR_LAUNCH_RETURN_URL) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "returnUrl must match the configured launch return URL");
    }
    const result = await createOperatorLaunch({ env, redis }, parsed.data);
    if (!result) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "operator launch is unavailable");
    }
    return pub(reply, result);
  });

  app.get("/v1/admin/operator/outbox", { preHandler: requireRole(["finance", "superadmin"]) }, async (req, reply) => {
    if (!operatorBridgeEnabled(env)) {
      return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "operator bridge is disabled");
    }
    const parsed = operatorOutboxQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid outbox query", parsed.error.flatten());
    }
    const admin = adminOf(req);
    const page = await repo.listOperatorOutbox(parsed.data);
    await audit(admin.id, admin.ip, admin.ua, {
      action: "OPERATOR_OUTBOX_VIEW",
      targetResource: "operator_outbox",
    });
    // payload is internal contract material; the read surface exposes only the
    // canonical row shape, with amount still an 8dp string.
    const items = page.items.map(({ payload: _payload, ...row }) => row);
    return pub(reply, { items, nextCursor: page.nextCursor });
  });

  // ---------- Threshold check (used by abnormal_win consumer thresholds) ----------
  app.get("/v1/admin/internal/config/:key", async (req, reply) => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "service token required");
    }
    const { key } = req.params as { key: string };
    const value = await repo.getConfig(key);
    return pub(reply, { key, value });
  });

  // ---------- Health ----------
  app.get("/health", async () => ({ status: "ok", service: "admin-risk" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.findByEmail("__probe__");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not-ready" });
    }
  });

  return app;
}

// ---------- Internal peer clients ----------

interface InternalResponse<T> { success?: boolean; data?: T; error?: unknown }

// Peer paths are assembled from operator-supplied identifiers. encodeURIComponent
// leaves dots untouched, so also encode them to prevent ".." from becoming a URL
// dot-segment after the peer client builds the final URL.
function peerSegment(value: string): string {
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

async function internalRequest<T>(method: "GET" | "POST" | "PATCH", baseUrl: string | undefined, path: string, token: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  if (!baseUrl) return null;
  // Defence in depth: never let a peer path alter the endpoint structure, even
  // if a future caller forgets to use peerSegment(). The query string is
  // intentional for ticket filtering, so only inspect the path portion.
  const pathname = path.split("?", 1)[0] ?? "";
  if (/(^|\/)\.\.(\/|$|\\)/.test(pathname) || pathname.includes("\\")) return null;
  const url = `${baseUrl.replace(/\/$/, "")}${path}`;
  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        // Fastify rejects an empty body that claims to be JSON; bodyless
        // calls (e.g. logout-all) must not set this header.
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "x-service-token": token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const parsed = (await res.json()) as InternalResponse<T>;
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

export class AuthInternalClient {
  constructor(private readonly base: string | undefined, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async getUser(id: string): Promise<Record<string, unknown> | null> {
    return internalRequest<{ user: Record<string, unknown> }>("GET", this.base, `/internal/users/${peerSegment(id)}`, this.token, undefined, this.fetchImpl).then((d) => d?.user ?? null);
  }
  async getUserDevices(id: string): Promise<unknown[]> {
    return internalRequest<{ devices: unknown[] }>("GET", this.base, `/internal/users/${peerSegment(id)}/devices`, this.token, undefined, this.fetchImpl).then((d) => d?.devices ?? []);
  }
  async getUserIdsForDevice(deviceId: string): Promise<string[]> {
    return internalRequest<{ userIds: string[] }>("GET", this.base, `/internal/devices/${peerSegment(deviceId)}/users`, this.token, undefined, this.fetchImpl).then((d) => d?.userIds ?? []);
  }
  async setUserStatus(id: string, status: string): Promise<boolean> {
    return (await internalRequest("PATCH", this.base, `/internal/users/${peerSegment(id)}/status`, this.token, { status }, this.fetchImpl)) !== null;
  }
  async logoutAll(id: string): Promise<boolean> {
    return (await internalRequest("POST", this.base, `/internal/users/${peerSegment(id)}/logout-all`, this.token, undefined, this.fetchImpl)) !== null;
  }
}

export class WalletInternalClient {
  constructor(private readonly base: string, private readonly token: string) {}

  async getWallet(userId: string): Promise<Record<string, unknown> | null> {
    return internalRequest<{ wallet: Record<string, unknown> }>("GET", this.base, `/internal/wallet/${peerSegment(userId)}`, this.token).then((d) => d?.wallet ?? null);
  }
}

export class GameInternalClient {
  constructor(private readonly base: string, private readonly token: string) {}

  async getLiveStats(): Promise<{ roundId: string | null; totalExposure: string | null } | null> {
    return internalRequest("GET", this.base, "/internal/stats/live", this.token);
  }
  async getRoundExposure(roundId: string): Promise<string | null> {
    return internalRequest<{ exposure: string }>("GET", this.base, `/internal/rounds/${peerSegment(roundId)}/exposure`, this.token).then((d) => d?.exposure ?? null);
  }
  async countRoundBets(roundId: string): Promise<number | null> {
    return internalRequest<{ count: number }>("GET", this.base, `/internal/rounds/${peerSegment(roundId)}/bets/count`, this.token).then((d) => d?.count ?? null);
  }
}

export class PaymentInternalClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  /** `pending` is the dashboard's alias for both gates of the dual-control flow. */
  async listWithdrawals(status: string): Promise<Record<string, unknown>[] | null> {
    const statuses = status === "pending"
      ? ["awaiting_approval", "awaiting_second_approval"]
      : [status];
    const pages = await Promise.all(statuses.map((s) =>
      internalRequest<{ items: Record<string, unknown>[] }>("GET", this.base, `/internal/payments?status=${encodeURIComponent(s)}`, this.token, undefined, this.fetchImpl),
    ));
    if (pages.some((p) => p === null)) return null;
    return pages.flatMap((p) => p?.items ?? []);
  }
  async getWithdrawal(id: string): Promise<Record<string, unknown> | null> {
    return internalRequest<{ payment: Record<string, unknown> }>("GET", this.base, `/internal/payments/${encodeURIComponent(id)}`, this.token, undefined, this.fetchImpl).then((d) => d?.payment ?? null);
  }
  private async reviewWithdrawal(id: string, decision: "approved" | "rejected", adminId: string): Promise<boolean> {
    return (await internalRequest("POST", this.base, `/internal/payments/${encodeURIComponent(id)}/review`, this.token, { decision, adminId }, this.fetchImpl)) !== null;
  }
  async approveWithdrawal(id: string, adminId: string): Promise<boolean> {
    return this.reviewWithdrawal(id, "approved", adminId);
  }
  async rejectWithdrawal(id: string, adminId: string): Promise<boolean> {
    return this.reviewWithdrawal(id, "rejected", adminId);
  }
}

export class OtaInternalClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async listBundles(): Promise<{ items: unknown[] } | null> {
    return internalRequest<{ items: unknown[] }>("GET", this.base, "/internal/bundles", this.token, undefined, this.fetchImpl);
  }
  async publishBundle(bundle: unknown): Promise<boolean> {
    // admin-risk already unwrapped the operator's `{ bundle }` body. OTA's
    // /internal/bundles validates flat fields; wrapping again produced a 400
    // that internalRequest turned into a permanent 502 at the admin boundary.
    return (await internalRequest("POST", this.base, "/internal/bundles", this.token, bundle, this.fetchImpl)) !== null;
  }
  async setBundleActive(id: string, active: boolean): Promise<boolean> {
    return (await internalRequest("PATCH", this.base, `/internal/bundles/${peerSegment(id)}`, this.token, { active }, this.fetchImpl)) !== null;
  }
}

/**
 * Support tickets. The operator-facing surface lives in this service
 * (`/v1/admin/support/*`); everything below is the admin-risk side of the
 * support-service internal API, called with the service token.
 */
export class SupportInternalClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async listTickets(filter: { status?: string; priority?: string; limit?: number }): Promise<{ tickets: unknown[] } | null> {
    const qs = new URLSearchParams();
    if (filter.status) qs.set("status", filter.status);
    if (filter.priority) qs.set("priority", filter.priority);
    const query = qs.toString();
    return internalRequest<{ tickets: unknown[] }>("GET", this.base, `/internal/tickets${query ? `?${query}` : ""}`, this.token, undefined, this.fetchImpl);
  }

  async getTicket(id: string): Promise<{ ticket: unknown; messages: unknown[] } | null> {
    return internalRequest("GET", this.base, `/internal/tickets/${peerSegment(id)}`, this.token, undefined, this.fetchImpl);
  }

  async viewTicket(id: string, justification: string): Promise<{ ticket: unknown; messages: unknown[] } | null> {
    return internalRequest("POST", this.base, `/internal/tickets/${peerSegment(id)}/view`, this.token, { justification }, this.fetchImpl);
  }

  async addReply(id: string, body: string): Promise<{ message: unknown } | null> {
    return internalRequest("POST", this.base, `/internal/tickets/${peerSegment(id)}/reply`, this.token, { body }, this.fetchImpl);
  }

  async assignTicket(id: string, adminId: string): Promise<{ ticket: unknown } | null> {
    return internalRequest("POST", this.base, `/internal/tickets/${peerSegment(id)}/assign`, this.token, { adminId }, this.fetchImpl);
  }

  async changeStatus(id: string, status: string, resolutionNote: string): Promise<{ ticket: unknown } | null> {
    const body: Record<string, unknown> = { status };
    if (resolutionNote) body.resolutionNote = resolutionNote;
    return internalRequest("PATCH", this.base, `/internal/tickets/${peerSegment(id)}/status`, this.token, body, this.fetchImpl);
  }

  async escalateTicket(id: string, note: string): Promise<{ ticket: unknown } | null> {
    return internalRequest("POST", this.base, `/internal/tickets/${peerSegment(id)}/escalate`, this.token, { note }, this.fetchImpl);
  }
}

/**
 * Aggregate personalization analytics. Called with the service token from an
 * already RBAC-checked admin route; the service has no admin concept of its own.
 */
export class PersonalizationInternalClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async analytics(days: number): Promise<Record<string, unknown> | null> {
    // Unwrap the service envelope here, like the other peer clients: the admin
    // route owns the public response shape and must not leak a nested copy.
    return internalRequest<{ analytics: Record<string, unknown> }>(
      "GET", this.base, `/internal/analytics?days=${days}`, this.token, undefined, this.fetchImpl,
    ).then((d) => d?.analytics ?? null);
  }
}

/**
 * Age/KYC attestation records. Called with the service token from an
 * already RBAC- and step-up-checked admin route; responsible-gaming owns the
 * row and the AGE_UNVERIFIED gate that reads it.
 */
export class ResponsibleGamingInternalClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  /** `null` means the hop failed; an object may still carry `attestation: null`. */
  async getAttestation(userId: string): Promise<{ attestation: AttestationRecord | null } | null> {
    return internalRequest<{ attestation: AttestationRecord | null }>(
      "GET", this.base, `/v1/internal/attestation/${peerSegment(userId)}`, this.token, undefined, this.fetchImpl,
    );
  }

  async setAttestation(userId: string, input: { ageStatus: string; kycStatus?: string; kycReference?: string }): Promise<AttestationRecord | null> {
    return internalRequest<{ attestation: AttestationRecord }>(
      "POST", this.base, "/v1/internal/attestation", this.token, { userId, ...input }, this.fetchImpl,
    ).then((d) => d?.attestation ?? null);
  }
}

export interface AttestationRecord {
  ageStatus: string;
  ageBand: string | null;
  kycStatus: string;
  kycReference: string | null;
  updatedAt: string;
}

export function randomId(): string {
  return randomUUID();
}

export { ROLE_LEVELS };