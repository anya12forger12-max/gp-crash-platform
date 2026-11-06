import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

import { supportEnvSchema, type SupportEnv } from "../src/env.js";
import { buildSupportService } from "../src/app.js";
import { FakeSupportRepository } from "./fake-repo.js";

/**
 * The support queue through the real routes.
 *
 * The properties under test are access control, not CRUD: a player can only
 * ever reach their own tickets (another player's ticket is 404, not 403, so
 * its existence is never confirmed); an agent view requires a justification;
 * a resolve requires a note; and the agent surface refuses a caller without
 * a support-family role.
 */

const env: SupportEnv = supportEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
});

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";

describe("support service", () => {
  let repo: FakeSupportRepository;

  beforeEach(() => {
    repo = new FakeSupportRepository();
  });

  const build = () => buildSupportService({ env, repo });

  const createTicket = async (app: Awaited<ReturnType<typeof buildSupportService>>, userId = USER) => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/support/tickets",
      headers: { "x-user-id": userId },
      payload: { subject: "Deposit not credited", category: "payment", body: "Paid two hours ago." },
    });
    expect(res.statusCode).toBe(201);
    return res.json().data.ticket as { id: string };
  };

  const agentHeaders = (role = "support") => ({
    "x-service-token": env.SERVICE_TOKEN,
    "x-admin-id": ADMIN,
    "x-admin-role": role,
  });

  it("GET /health returns ok", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("a player opens a ticket and reads it back with the opening message", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const res = await app.inject({
      method: "GET",
      url: `/v1/support/tickets/${ticket.id}`,
      headers: { "x-user-id": USER },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.ticket.subject).toBe("Deposit not credited");
    expect(data.ticket.status).toBe("open");
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].body).toBe("Paid two hours ago.");
    await app.close();
  });

  it("a player cannot reach another player's ticket", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    for (const method of ["GET", "POST"] as const) {
      const res = await app.inject({
        method,
        url: method === "GET" ? `/v1/support/tickets/${ticket.id}` : `/v1/support/tickets/${ticket.id}/messages`,
        headers: { "x-user-id": OTHER },
        payload: method === "POST" ? { body: "hello" } : undefined,
      });
      // 404, not 403: the existence of someone else's ticket is never confirmed
      expect(res.statusCode).toBe(404);
    }
    await app.close();
  });

  it("player routes require a user context", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/v1/support/tickets" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("a player can reply while the ticket is open, and not after it resolves", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const ok = await app.inject({
      method: "POST",
      url: `/v1/support/tickets/${ticket.id}/messages`,
      headers: { "x-user-id": USER },
      payload: { body: "Adding the tx hash." },
    });
    expect(ok.statusCode).toBe(201);
    await repo.updateTicket(ticket.id, { status: "resolved", resolved: true });
    const closed = await app.inject({
      method: "POST",
      url: `/v1/support/tickets/${ticket.id}/messages`,
      headers: { "x-user-id": USER },
      payload: { body: "One more thing." },
    });
    expect(closed.statusCode).toBe(422);
    await app.close();
  });

  it("the agent queue lists tickets without player balances", async () => {
    const app = await build();
    await createTicket(app);
    const res = await app.inject({ method: "GET", url: "/internal/tickets?status=open", headers: agentHeaders() });
    expect(res.statusCode).toBe(200);
    const tickets = res.json().data.tickets;
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).not.toHaveProperty("balance");
    await app.close();
  });

  it("an agent view requires a justification and records who viewed it", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const refused = await app.inject({
      method: "POST",
      url: `/internal/tickets/${ticket.id}/view`,
      headers: agentHeaders(),
      payload: {},
    });
    expect(refused.statusCode).toBe(400);
    const viewed = await app.inject({
      method: "POST",
      url: `/internal/tickets/${ticket.id}/view`,
      headers: agentHeaders(),
      payload: { justification: "Player reports a missing deposit" },
    });
    expect(viewed.statusCode).toBe(200);
    expect(repo.events).toHaveLength(1);
    expect(repo.events[0]).toMatchObject({ ticketId: ticket.id, adminId: ADMIN, action: "view", note: "Player reports a missing deposit" });
    await app.close();
  });

  it("the agent surface refuses a role outside the support family", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/internal/tickets", headers: agentHeaders("finance") });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("the agent surface requires the service token", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/internal/tickets", headers: { "x-admin-id": ADMIN, "x-admin-role": "support" } });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("an agent reply moves open to pending; resolving requires a note", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const replied = await app.inject({
      method: "POST",
      url: `/internal/tickets/${ticket.id}/reply`,
      headers: agentHeaders(),
      payload: { body: "Checking with the provider now." },
    });
    expect(replied.statusCode).toBe(201);
    expect((await repo.getTicket(ticket.id))?.status).toBe("pending");
    const refused = await app.inject({
      method: "PATCH",
      url: `/internal/tickets/${ticket.id}/status`,
      headers: agentHeaders(),
      payload: { status: "resolved" },
    });
    expect(refused.statusCode).toBe(400);
    const resolved = await app.inject({
      method: "PATCH",
      url: `/internal/tickets/${ticket.id}/status`,
      headers: agentHeaders(),
      payload: { status: "resolved", resolutionNote: "Provider confirmed the deposit." },
    });
    expect(resolved.statusCode).toBe(200);
    const after = await repo.getTicket(ticket.id);
    expect(after?.status).toBe("resolved");
    expect(after?.resolvedAt).not.toBeNull();
    await app.close();
  });

  it("escalation bumps priority one level and refuses to go past urgent", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const bumped = await app.inject({ method: "POST", url: `/internal/tickets/${ticket.id}/escalate`, headers: agentHeaders(), payload: {} });
    expect(bumped.statusCode).toBe(200);
    expect((await repo.getTicket(ticket.id))?.priority).toBe("high");
    await repo.updateTicket(ticket.id, { priority: "urgent" });
    const refused = await app.inject({ method: "POST", url: `/internal/tickets/${ticket.id}/escalate`, headers: agentHeaders(), payload: {} });
    expect(refused.statusCode).toBe(422);
    await app.close();
  });

  it("assignment is recorded as an event", async () => {
    const app = await build();
    const ticket = await createTicket(app);
    const assignee = randomUUID();
    const res = await app.inject({
      method: "POST",
      url: `/internal/tickets/${ticket.id}/assign`,
      headers: agentHeaders("risk"),
      payload: { adminId: assignee },
    });
    expect(res.statusCode).toBe(200);
    expect((await repo.getTicket(ticket.id))?.assignedAdminId).toBe(assignee);
    expect(repo.events.at(-1)).toMatchObject({ action: "assign", adminId: ADMIN, note: assignee });
    await app.close();
  });
});
