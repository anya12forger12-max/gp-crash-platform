import { registerErrorHandler, checkRateLimit } from "@gp/config";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { z } from "zod";
import { ERROR_CODES, serviceTokenOk } from "@gp/shared-types";

import type { SupportEnv } from "./env.js";
import {
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  type SupportRepository,
  type TicketPriority,
  type TicketStatus,
} from "./repo.js";

/**
 * Support service.
 *
 * Player side: open and follow your own tickets. Agent side: a queue, a
 * view that requires a justification, replies, assignment, status changes
 * and escalation. There is no money surface here and no way to act as a
 * player.
 *
 * Agent authorization stays in admin-risk: it authenticates the admin
 * JWT, checks the role, then calls this service's /internal/* routes with
 * the service token and x-admin-id / x-admin-role headers. This service
 * re-checks both, so a direct call without admin-risk still needs a
 * support-family role.
 */

export interface BuildOptions {
  env: SupportEnv;
  repo: SupportRepository;
}

const AGENT_ROLES = new Set(["support", "risk", "superadmin"]);

const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(120),
  category: z.enum(TICKET_CATEGORIES),
  priority: z.enum(TICKET_PRIORITIES).default("normal"),
  body: z.string().trim().min(1).max(4000),
});

const messageSchema = z.object({ body: z.string().trim().min(1).max(4000) });
const justificationSchema = z.object({ justification: z.string().trim().min(3).max(500) });
const assignSchema = z.object({ adminId: z.string().trim().min(1).max(128) });
const statusSchema = z.object({
  status: z.enum(TICKET_STATUSES),
  resolutionNote: z.string().trim().min(1).max(2000).optional(),
});
const escalateSchema = z.object({ note: z.string().trim().min(1).max(1000).optional() });

const NEXT_PRIORITY: Record<TicketPriority, TicketPriority | null> = {
  low: "normal",
  normal: "high",
  high: "urgent",
  urgent: null,
};

function headerString(req: FastifyRequest, name: string): string | null {
  const v = req.headers[name];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export async function buildSupportService(opts: BuildOptions) {
  const { env, repo } = opts;
  const app = Fastify({ logger: env.LOG_LEVEL !== "silent" });
  const redis = new Redis(env.REDIS_URL);
  registerErrorHandler(app);

  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (path === "/health" || path === "/ready") return;
    const decision = await checkRateLimit(redis, null, req.ip, env.RATELIMIT_MAX_REQUESTS, env.RATELIMIT_WINDOW_MS, "support");
    if (!decision.allowed) {
      reply.header("retry-after", String(Math.ceil(decision.retryAfterMs / 1000)));
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "rate limit exceeded" } });
    }
  });
  await app.register(cors, { origin: env.CORS_ORIGIN.split(",") });

  const deny = (reply: any, status: number, code: string, message: string) =>
    reply.code(status).send({ request_id: "", error: { code, message } });
  const pub = (reply: any, data: object, status = 200) =>
    reply.code(status).send({ request_id: "", success: true, data });

  const requireUser = (req: FastifyRequest, reply: any): string | null => {
    const userId = headerString(req, "x-user-id");
    if (!userId) {
      deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "missing user context");
      return null;
    }
    return userId;
  };

  const requireAgent = (req: FastifyRequest, reply: any): { adminId: string; role: string } | null => {
    if (!serviceTokenOk(req.headers, env.SERVICE_TOKEN)) {
      deny(reply, 401, ERROR_CODES.UNAUTHORIZED, "invalid service token");
      return null;
    }
    const adminId = headerString(req, "x-admin-id");
    const role = headerString(req, "x-admin-role");
    if (!adminId || !role || !AGENT_ROLES.has(role)) {
      deny(reply, 403, ERROR_CODES.FORBIDDEN, "insufficient role for this operation");
      return null;
    }
    return { adminId, role };
  };

  app.get("/health", async () => ({ status: "ok", service: "support" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await repo.getTicket("__probe__");
      return reply.code(200).send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not-ready" });
    }
  });

  // ---------- player ----------
  app.post("/v1/support/tickets", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const parsed = createTicketSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid ticket payload");
    }
    const ticket = await repo.createTicket({
      id: randomUUID(),
      userId,
      subject: parsed.data.subject,
      category: parsed.data.category,
      priority: parsed.data.priority,
      body: parsed.data.body,
    });
    const messages = await repo.listMessages(ticket.id);
    return pub(reply, { ticket, messages }, 201);
  });

  app.get("/v1/support/tickets", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    return pub(reply, { tickets: await repo.listTicketsByUser(userId, 100) });
  });

  app.get("/v1/support/tickets/:id", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    // 404, not 403: another user's ticket must not be confirmable
    if (!ticket || ticket.userId !== userId) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    return pub(reply, { ticket, messages: await repo.listMessages(id) });
  });

  app.post("/v1/support/tickets/:id/messages", async (req, reply) => {
    const userId = requireUser(req, reply);
    if (!userId) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket || ticket.userId !== userId) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    if (ticket.status === "resolved" || ticket.status === "closed") {
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "ticket is closed");
    }
    const parsed = messageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "body is required");
    const message = await repo.addMessage({
      id: randomUUID(),
      ticketId: id,
      authorType: "player",
      authorId: userId,
      body: parsed.data.body,
    });
    return pub(reply, { message }, 201);
  });

  // ---------- agent (internal; called by admin-risk) ----------
  app.get("/internal/tickets", async (req, reply) => {
    if (!requireAgent(req, reply)) return reply;
    const q = req.query as { status?: string; priority?: string; limit?: string };
    if (q.status !== undefined && !(TICKET_STATUSES as readonly string[]).includes(q.status)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid status filter");
    }
    if (q.priority !== undefined && !(TICKET_PRIORITIES as readonly string[]).includes(q.priority)) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid priority filter");
    }
    const tickets = await repo.listTicketsAgent({
      status: q.status as TicketStatus | undefined,
      priority: q.priority as TicketPriority | undefined,
      limit: Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200),
    });
    return pub(reply, { tickets });
  });

  app.post("/internal/tickets/:id/view", async (req, reply) => {
    const agent = requireAgent(req, reply);
    if (!agent) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    const parsed = justificationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "a justification of at least 3 characters is required to view a ticket");
    }
    // who viewed what, when, and under what justification
    await repo.recordEvent({ id: randomUUID(), ticketId: id, adminId: agent.adminId, action: "view", note: parsed.data.justification });
    return pub(reply, { ticket, messages: await repo.listMessages(id) });
  });

  app.post("/internal/tickets/:id/reply", async (req, reply) => {
    const agent = requireAgent(req, reply);
    if (!agent) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    if (ticket.status === "resolved" || ticket.status === "closed") {
      return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "ticket is closed");
    }
    const parsed = messageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "body is required");
    const message = await repo.addMessage({
      id: randomUUID(),
      ticketId: id,
      authorType: "agent",
      authorId: agent.adminId,
      body: parsed.data.body,
    });
    if (ticket.status === "open") {
      await repo.updateTicket(id, { status: "pending" });
    }
    await repo.recordEvent({ id: randomUUID(), ticketId: id, adminId: agent.adminId, action: "reply" });
    return pub(reply, { message }, 201);
  });

  app.post("/internal/tickets/:id/assign", async (req, reply) => {
    const agent = requireAgent(req, reply);
    if (!agent) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    const parsed = assignSchema.safeParse(req.body ?? {});
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "adminId is required");
    const updated = await repo.updateTicket(id, { assignedAdminId: parsed.data.adminId });
    await repo.recordEvent({ id: randomUUID(), ticketId: id, adminId: agent.adminId, action: "assign", note: parsed.data.adminId });
    return pub(reply, { ticket: updated });
  });

  app.patch("/internal/tickets/:id/status", async (req, reply) => {
    const agent = requireAgent(req, reply);
    if (!agent) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    const parsed = statusSchema.safeParse(req.body ?? {});
    if (!parsed.success) return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "invalid status payload");
    if (parsed.data.status === "resolved" && !parsed.data.resolutionNote) {
      return deny(reply, 400, ERROR_CODES.VALIDATION_ERROR, "resolutionNote is required to resolve a ticket");
    }
    const updated = await repo.updateTicket(id, {
      status: parsed.data.status,
      resolutionNote: parsed.data.resolutionNote,
      resolved: parsed.data.status === "resolved",
    });
    await repo.recordEvent({
      id: randomUUID(),
      ticketId: id,
      adminId: agent.adminId,
      action: "status_change",
      note: `${ticket.status}->${parsed.data.status}`,
    });
    return pub(reply, { ticket: updated });
  });

  app.post("/internal/tickets/:id/escalate", async (req, reply) => {
    const agent = requireAgent(req, reply);
    if (!agent) return reply;
    const { id } = req.params as { id: string };
    const ticket = await repo.getTicket(id);
    if (!ticket) return deny(reply, 404, ERROR_CODES.NOT_FOUND, "ticket not found");
    const next = NEXT_PRIORITY[ticket.priority];
    if (!next) return deny(reply, 422, ERROR_CODES.VALIDATION_ERROR, "ticket is already urgent");
    const parsed = escalateSchema.safeParse(req.body ?? {});
    const updated = await repo.updateTicket(id, { priority: next });
    await repo.recordEvent({
      id: randomUUID(),
      ticketId: id,
      adminId: agent.adminId,
      action: "escalate",
      note: parsed.success && parsed.data.note ? parsed.data.note : `${ticket.priority}->${next}`,
    });
    return pub(reply, { ticket: updated });
  });

  return app;
}
