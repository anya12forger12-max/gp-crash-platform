import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Pool } from "pg";

import { buildSupportService } from "../../services/support/src/app.js";
import { PgSupportRepository } from "../../services/support/src/repo.js";
import { supportEnvSchema, type SupportEnv } from "../../services/support/src/env.js";

/**
 * The support ticket lifecycle, through the real Postgres repository.
 *
 * The unit suite (`services/support/test/support.test.ts`) drives the real routes
 * against an in-memory fake repository, which is exactly what it is for: access
 * control and business rules. This file closes the other half of the gap the
 * coverage gate exists to catch -- the SQL that stores tickets, messages and the
 * per-ticket agent event trail must run against a real database, or a migration
 * drift or a column-name slip only surfaces in production.
 *
 * The player surface is exercised end to end: open -> read own -> read others
 * blocked; then the agent half: reply moves open -> pending, resolve requires a
 * note, and a resolved ticket refuses new player messages.
 */

const DATABASE_URL = process.env.IT_DATABASE_URL;
const REDIS_URL = process.env.IT_REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  throw new Error("tests/integration must run via scripts/integration-test.sh");
}

const BASE_DB = DATABASE_URL.split("?")[0] ?? "";
const pool = new Pool({ connectionString: `${BASE_DB}?options=-csearch_path%3Dsupport`, max: 4 });

const env: SupportEnv = supportEnvSchema.parse({
  NODE_ENV: "test",
  DATABASE_URL: `${BASE_DB}?options=-csearch_path%3Dsupport`,
  REDIS_URL,
  SERVICE_TOKEN: "integration-service-token-0123456789",
  LOG_LEVEL: "silent",
});

let app: Awaited<ReturnType<typeof buildSupportService>>;

beforeAll(async () => {
  const repo = new PgSupportRepository(pool);
  app = await buildSupportService({ env, repo });
}, 60_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
});

beforeEach(async () => {
  await pool.query("TRUNCATE support_tickets, support_messages, support_ticket_events CASCADE");
});

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";

const agentHeaders = () => ({
  "x-service-token": env.SERVICE_TOKEN,
  "x-admin-id": ADMIN,
  "x-admin-role": "support",
});

describe("the support ticket lifecycle, through the real Postgres repository", () => {
  it("serves health", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });

  it("a player opens a ticket and reads it back with the opening message", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/support/tickets",
      headers: { "x-user-id": USER },
      payload: { subject: "Deposit not credited", category: "payment", body: "Paid two hours ago." },
    });
    expect(created.statusCode).toBe(201);
    const ticketId = (created.json().data as { ticket: { id: string } }).ticket.id;

    const got = await app.inject({ method: "GET", url: `/v1/support/tickets/${ticketId}`, headers: { "x-user-id": USER } });
    expect(got.statusCode).toBe(200);
    const data = got.json().data as { ticket: { subject: string; status: string }; messages: Array<{ body: string }> };
    expect(data.ticket.subject).toBe("Deposit not credited");
    expect(data.ticket.status).toBe("open");
    expect(data.messages).toHaveLength(1);
  });

  it("a player cannot read another player's ticket", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/support/tickets",
      headers: { "x-user-id": USER },
      payload: { subject: "Crash multiplier disputed", category: "game", body: "The round was rigged." },
    });
    const ticketId = (created.json().data as { ticket: { id: string } }).ticket.id;
    const res = await app.inject({ method: "GET", url: `/v1/support/tickets/${ticketId}`, headers: { "x-user-id": OTHER } });
    expect(res.statusCode).toBe(404);
  });

  it("an agent reply moves the ticket open -> pending and the player can continue", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/support/tickets",
      headers: { "x-user-id": USER },
      payload: { subject: "Withdrawal stuck", category: "payment", body: "Awaiting the provider." },
    });
    const ticketId = (created.json().data as { ticket: { id: string } }).ticket.id;

    const reply = await app.inject({
      method: "POST",
      url: `/internal/tickets/${ticketId}/reply`,
      headers: agentHeaders(),
      payload: { body: "Checking with the provider now." },
    });
    expect(reply.statusCode).toBe(201);

    const after = await app.inject({ method: "GET", url: `/v1/support/tickets/${ticketId}`, headers: { "x-user-id": USER } });
    const data = after.json().data as { ticket: { status: string } };
    expect(data.ticket.status).toBe("pending");

    const playerMessage = await app.inject({
      method: "POST",
      url: `/v1/support/tickets/${ticketId}/messages`,
      headers: { "x-user-id": USER },
      payload: { body: "Still waiting on my side." },
    });
    expect(playerMessage.statusCode).toBe(201);
  });

  it("resolving requires a resolution note and closes the ticket to new player messages", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/support/tickets",
      headers: { "x-user-id": USER },
      payload: { subject: "Account locked", category: "account", body: "Cannot sign in." },
    });
    const ticketId = (created.json().data as { ticket: { id: string } }).ticket.id;

    const resolved = await app.inject({
      method: "PATCH",
      url: `/internal/tickets/${ticketId}/status`,
      headers: agentHeaders(),
      payload: { status: "resolved", resolutionNote: "Provider confirmed the lapse." },
    });
    expect(resolved.statusCode).toBe(200);

    const denied = await app.inject({
      method: "POST",
      url: `/v1/support/tickets/${ticketId}/messages`,
      headers: { "x-user-id": USER },
      payload: { body: "Anyone still looking into this?" },
    });
    expect(denied.statusCode).toBe(422);

    // the note is required to resolve; a close is a different transition and the
    // service does not ask for a note on it, so this is the resolve that must be refused
    const missingNote = await app.inject({
      method: "PATCH",
      url: `/internal/tickets/${ticketId}/status`,
      headers: agentHeaders(),
      payload: { status: "resolved" },
    });
    expect(missingNote.statusCode).toBe(400);
  });
});
