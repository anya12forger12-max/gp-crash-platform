import { registerErrorHandler, walletServiceToken, clientIpFromRequest } from "@gp/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { EventBus } from "@gp/event-bus";
import type { InternalEventType } from "@gp/shared-types";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";
import type { AdminRiskEnv } from "./env.js";
import type { AdminRiskRepository, RiskFlagRow, RiskFlagStatus } from "./repo.js";
import { totp, verifyTotp } from "./totp.js";
import { trustedProxySetFor } from "./trusted-proxies.js";
import { mintAdminToken, verifyAdminToken, type AdminRole } from "./tokens.js";
import { withdrawalApprovalAuthority } from "./withdrawal-authority.js";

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
const DLQ_TYPE_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function clientIp(
  req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } },
  trustedProxyIps: string | undefined,
): string {
  // Forwarding headers are consulted only from an allowlisted proxy peer. An
  // admin token is bound to this address and the audit trail hashes it, so a
  // caller who could set X-Real-IP could otherwise mint a token bound to an
  // address they do not own and evade the binding on every later request.
  // CIDR entries are matched against the immediate peer only; a direct caller
  // with spoofed headers never becomes "trusted".
  return clientIpFromRequest(req, trustedProxySetFor(trustedProxyIps, req.socket?.remoteAddress));
}

function clientUa(req: { headers: Record<string, unknown> }): string {
  const ua = req.headers["user-agent"];
  return typeof ua === "string" ? ua : "unknown";
}

function headerString(headers: Record<string, unknown>, name: string): string | null {
  const v = headers[name];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export async function buildAdminService(opts: AdminAppBuildOptions): Promise<FastifyInstance> {
  const { env, repo, redis } = opts;
  const bus = opts.bus;
  const publish = opts.publish ?? ((type: InternalEventType, payload: Record<string, unknown>) => new EventBus(env.REDIS_URL).publish(type, payload));
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });
  registerErrorHandler(app);

  const authApi = new AuthInternalClient(env.AUTH_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch);
  const walletApi = env.WALLET_URL ? new WalletInternalClient(env.WALLET_URL, walletServiceToken(env)) : null;
  const gameApi = env.GAME_URL ? new GameInternalClient(env.GAME_URL, env.SERVICE_TOKEN) : null;
  const paymentApi = env.PAYMENT_URL ? new PaymentInternalClient(env.PAYMENT_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch) : null;
  const otaApi = env.OTA_URL ? new OtaInternalClient(env.OTA_URL, env.SERVICE_TOKEN) : null;
  const supportApi = env.SUPPORT_URL ? new SupportInternalClient(env.SUPPORT_URL, env.SERVICE_TOKEN, opts.fetchImpl ?? fetch) : null;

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

  const requireRole = (roles: AdminRole[] | "all") => async (
    req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } },
    reply: FastifyReply,
  ) => {
    const token = bearerToken(req);
    if (!token) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing bearer token");
    const result = verifyAdminToken(env.ADMIN_JWT_SECRET, token, clientIp(req, env.TRUSTED_PROXY_IPS), clientUa(req));
    if (!result.ok) return deny(reply, 401, ERROR_CODES.UNAUTHORIZED, result.reason);
    // A logout deletes the Redis session key, so a copied token cannot outlive
    // the operator's session even while the JWT itself is still unexpired.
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
      ip: clientIp(req, env.TRUSTED_PROXY_IPS),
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
   * Step-up authentication for actions that move money or change what software
   * every client runs. A 15-minute JWT proves the operator logged in once; it
   * does not prove the person at the keyboard still holds their TOTP device.
   */
  const requireStepUp = async (req: FastifyRequest, reply: FastifyReply, adminId: string): Promise<boolean> => {
    const fail = async (status: number, message: string): Promise<boolean> => {
      await audit(adminId, clientIp(req, env.TRUSTED_PROXY_IPS), clientUa(req), {
        action: "STEP_UP_FAILED", required: false,
        targetResource: "admin", targetId: adminId,
      });
      deny(reply, status, status === 429 ? ERROR_CODES.RATE_LIMITED : ERROR_CODES.INVALID_OTP, message);
      return false;
    };

    const failKey = `admin:totp:fail:${adminId}`;
    const failures = await redis.incr(failKey);
    if (failures === 1) await redis.pexpire(failKey, 15 * 60 * 1000);
    if (failures > 5) return fail(429, "too many failed step-up codes");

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
    const ip = clientIp(req, env.TRUSTED_PROXY_IPS);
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
    return pub(reply, { withdrawals: w });
  });

  app.post("/v1/admin/withdrawals/:id/approve", { preHandler: requireRole(["finance", "superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    if (!paymentApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service not configured");
    const before = await paymentApi.getWithdrawal(id);
    if (!before) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "withdrawal not found");
    const authority = withdrawalApprovalAuthority(admin.role, before.amount);
    if (!authority.allowed) {
      await audit(admin.id, admin.ip, admin.ua, {
        action: "WITHDRAWAL_APPROVAL_DENIED",
        targetResource: "withdrawal",
        targetId: id,
        afterState: { reason: authority.reason, amount: before.amount ?? null },
      });
      return deny(reply, 403, ERROR_CODES.FORBIDDEN, authority.reason);
    }
    const res = await paymentApi.approveWithdrawal(id, admin.id);
    if (!res) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "payment service approval failed");
    await audit(admin.id, admin.ip, admin.ua, {
      action: "WITHDRAWAL_APPROVAL", required: true,
      targetResource: "withdrawal",
      targetId: id,
      beforeState: before,
      afterState: { decision: "approved", adminId: admin.id, status: res.status },
    });
    // Dual control means the first approval is not the financial decision:
    // payment only moves the money after a *different* admin approves again.
    // `withdrawal.reviewed` is documented as terminal, so publish it only for
    // the completed payout, never for the intermediate stage.
    if (res.status === "completed") {
      await publish("withdrawal.reviewed", { paymentId: id, decision: "approved", adminId: admin.id });
    }
    return pub(reply, { id, decision: "approved", status: res.status });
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
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_LIST", targetResource: "support_ticket" });
    return pub(reply, { tickets: listed.tickets });
  });

  app.get("/v1/admin/support/tickets/:id", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const found = await supportApi.getTicket(id);
    if (!found) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_VIEW", targetResource: "support_ticket", targetId: id });
    return pub(reply, found);
  });

  app.post("/v1/admin/support/tickets/:id/view", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const parsed = (req.body ?? {}) as { justification?: string };
    const viewed = await supportApi.viewTicket(id, parsed.justification ?? "");
    if (!viewed) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_VIEW", targetResource: "support_ticket", targetId: id });
    return pub(reply, viewed);
  });

  app.post("/v1/admin/support/tickets/:id/reply", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const parsed = (req.body ?? {}) as { body?: string };
    const replied = await supportApi.addReply(id, parsed.body ?? "");
    if (!replied) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_REPLY", required: true, targetResource: "support_ticket", targetId: id });
    return pub(reply, replied);
  });

  app.post("/v1/admin/support/tickets/:id/assign", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const parsed = (req.body ?? {}) as { adminId?: string };
    const assigned = await supportApi.assignTicket(id, parsed.adminId ?? "");
    if (!assigned) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_ASSIGN", required: true, targetResource: "support_ticket", targetId: id });
    return pub(reply, assigned);
  });

  app.patch("/v1/admin/support/tickets/:id/status", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const parsed = (req.body ?? {}) as { status?: string; resolutionNote?: string };
    const changed = await supportApi.changeStatus(id, parsed.status ?? "", parsed.resolutionNote ?? "");
    if (!changed) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_STATUS", required: true, targetResource: "support_ticket", targetId: id });
    return pub(reply, changed);
  });

  app.post("/v1/admin/support/tickets/:id/escalate", { preHandler: requireRole(TICKET_AGENT_ROLES) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!supportApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "support service not configured");
    const escalated = await supportApi.escalateTicket(id, (req.body as { note?: string } | undefined)?.note ?? "");
    if (!escalated) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "support service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "SUPPORT_TICKET_ESCALATE", required: true, targetResource: "support_ticket", targetId: id });
    return pub(reply, escalated);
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

  // ---------- Internal event DLQ (superadmin) ----------
  app.get<{ Querystring: { type?: string; limit?: string } }>("/v1/admin/events/dlq", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const type = req.query?.type;
    if (!type || !DLQ_TYPE_RE.test(type)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "a valid event type is required");
    }
    if (!bus) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "event bus not configured");
    const limit = Math.min(Math.max(Number(req.query?.limit ?? 100), 1), 1000);
    const [entries, count] = await Promise.all([bus.readDlq(type, { count: limit }), bus.dlqLength(type)]);
    await audit(admin.id, admin.ip, admin.ua, { action: "EVENT_DLQ_VIEW", targetResource: "event_dlq", targetId: type });
    return pub(reply, { type, count, entries });
  });

  app.post<{ Params: { type: string }; Body: { ids?: string[] } }>("/v1/admin/events/dlq/:type/replay", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { type } = req.params;
    if (!DLQ_TYPE_RE.test(type)) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid event type");
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.length === 0))) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "ids must be an array of stream ids");
    }
    if (!bus) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "event bus not configured");
    const result = await bus.replayDlq(type, ids as string[] | undefined);
    if (result.replayed.length === 0) {
      return deny(reply, 404, ERROR_CODES.NOT_FOUND, "no matching dead-lettered events");
    }
    await audit(admin.id, admin.ip, admin.ua, {
      action: "EVENT_DLQ_REPLAY", required: true,
      targetResource: "event_dlq", targetId: type,
      afterState: { replayed: result.replayed, skipped: result.skipped },
    });
    return pub(reply, { type, ...result });
  });

  // ---------- OTA bundles (superadmin) ----------
  app.get("/v1/admin/bundles", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    if (!otaApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service not configured");
    const bundles = await otaApi.listBundles();
    if (bundles === null) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service unreachable");
    await audit(admin.id, admin.ip, admin.ua, { action: "BUNDLE_LIST", targetResource: "bundle" });
    return pub(reply, { bundles });
  });

  app.post("/v1/admin/bundles", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    if (!otaApi) return deny(reply, 503, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service not configured");
    const { bundle } = (req.body ?? {}) as { bundle?: unknown };
    if (bundle === undefined) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "bundle payload is required");
    const ok = await otaApi.publishBundle(bundle);
    if (!ok) return deny(reply, 502, ERROR_CODES.SERVICE_UNAVAILABLE, "ota service failed to register bundle");
    await audit(admin.id, admin.ip, admin.ua, { action: "BUNDLE_PUBLISH", required: true, targetResource: "bundle", afterState: { bundle: typeof bundle === "object" ? bundle : { _raw: true } } });
    return pub(reply, { ok: true });
  });

  app.patch("/v1/admin/bundles/:id", { preHandler: requireRole(["superadmin"]) }, async (req, reply) => {
    const admin = adminOf(req);
    const { id } = req.params as { id: string };
    if (!(await requireStepUp(req, reply, admin.id))) return reply;
    const { active } = (req.body ?? {}) as { active?: boolean };
    if (typeof active !== "boolean") return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "active must be a boolean");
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
// leaves dots untouched, so encode them too to prevent ".." becoming a URL
// dot-segment once the peer client builds the final URL.
function peerSegment(value: string): string {
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

async function internalRequest<T>(method: "GET" | "POST" | "PATCH", baseUrl: string | undefined, path: string, token: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  if (!baseUrl) return null;
  // Defence in depth: a peer path must never alter the endpoint structure. The
  // query string is intentional for ticket filtering, so inspect only the path.
  const pathname = path.split("?", 1)[0] ?? "";
  if (/(^|\/)\.\.(\/|$|\\)/.test(pathname) || pathname.includes("\\")) return null;
  const url = `${baseUrl.replace(/\/$/, "")}${path}`;
  try {
    // Only declare JSON when a body is actually sent. Fastify rejects a request
    // that says application/json but carries zero bytes, which turned the
    // body-less logout-all POST into a 400 and silently skipped revocation.
    const res = await fetchImpl(url, {
      method,
      headers: {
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
  constructor(
    private readonly base: string | undefined,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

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
  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async listWithdrawals(status: string): Promise<unknown> {
    // The admin UI still calls the queue "pending"; payment stores the two
    // live review states and maps `pending` to both of them.
    const query = status === "pending" ? "pending" : status;
    return internalRequest("GET", this.base, `/internal/payments?status=${encodeURIComponent(query)}`, this.token, undefined, this.fetchImpl);
  }
  async getWithdrawal(id: string): Promise<Record<string, unknown> | null> {
    return internalRequest<{ withdrawal: Record<string, unknown> }>(
      "GET", this.base, `/internal/payments/${encodeURIComponent(id)}`, this.token, undefined, this.fetchImpl,
    ).then((d) => d?.withdrawal ?? null);
  }
  async approveWithdrawal(id: string, adminId: string): Promise<{ status: string; requiresSecondApproval?: boolean } | null> {
    return internalRequest<{ status: string; requiresSecondApproval?: boolean }>(
      "POST", this.base, `/internal/payments/${encodeURIComponent(id)}/approve`, this.token,
      { adminId }, this.fetchImpl,
    );
  }
  async rejectWithdrawal(id: string, adminId: string): Promise<boolean> {
    return (await internalRequest(
      "POST", this.base, `/internal/payments/${encodeURIComponent(id)}/reject`, this.token,
      { adminId }, this.fetchImpl,
    )) !== null;
  }
}

export class OtaInternalClient {
  constructor(private readonly base: string, private readonly token: string) {}

  async listBundles(): Promise<unknown> {
    return internalRequest("GET", this.base, "/internal/bundles", this.token);
  }
  async publishBundle(bundle: unknown): Promise<boolean> {
    return (await internalRequest("POST", this.base, "/internal/bundles", this.token, { bundle })) !== null;
  }
  async setBundleActive(id: string, active: boolean): Promise<boolean> {
    return (await internalRequest("PATCH", this.base, `/internal/bundles/${peerSegment(id)}`, this.token, { active })) !== null;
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

export function randomId(): string {
  return randomUUID();
}

export { ROLE_LEVELS };