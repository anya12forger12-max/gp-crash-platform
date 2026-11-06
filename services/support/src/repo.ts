import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

/**
 * Support tickets and messages.
 *
 * Two invariants shape this module:
 *
 * 1. A support agent can read and write tickets, and nothing else. There is
 *    no wallet or game client here, no money movement, and no endpoint that
 *    lets an agent act as a player. Impersonation would need a hard session
 *    boundary that support never gets.
 * 2. Every agent view and action is recorded. The support-ticket event table
 *    is the support-side record (who viewed what, when). The hash-chained
 *    admin audit trail in admin-risk records the same action from the
 *    operator side. Either one alone would be a half-trail.
 */

export type TicketStatus = "open" | "pending" | "resolved" | "closed";
export type TicketPriority = "low" | "normal" | "high" | "urgent";
export type TicketCategory = "account" | "payment" | "game" | "responsible_gaming" | "other";
export type MessageAuthorType = "player" | "agent";
export type TicketEventAction = "view" | "reply" | "assign" | "status_change" | "escalate";

// zod v3's `z.enum` requires a readonly tuple of literals (not a readonly
// array of string-literal unions), so these are const-asserted tuples.
export const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TICKET_CATEGORIES = ["account", "payment", "game", "responsible_gaming", "other"] as const;

export interface TicketRow {
  id: string;
  userId: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  assignedAdminId: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface MessageRow {
  id: string;
  ticketId: string;
  authorType: MessageAuthorType;
  authorId: string;
  body: string;
  createdAt: string;
}

export interface TicketEventRow {
  id: string;
  ticketId: string;
  adminId: string;
  action: TicketEventAction;
  note: string | null;
  createdAt: string;
}

export interface SupportRepository {
  createTicket(input: {
    id: string;
    userId: string;
    subject: string;
    category: TicketCategory;
    priority: TicketPriority;
    body: string;
  }): Promise<TicketRow>;
  getTicket(id: string): Promise<TicketRow | null>;
  listTicketsByUser(userId: string, limit: number): Promise<TicketRow[]>;
  listTicketsAgent(filter: { status?: TicketStatus; priority?: TicketPriority; limit: number }): Promise<TicketRow[]>;
  listMessages(ticketId: string): Promise<MessageRow[]>;
  addMessage(input: { id: string; ticketId: string; authorType: MessageAuthorType; authorId: string; body: string }): Promise<MessageRow>;
  updateTicket(
    id: string,
    patch: {
      status?: TicketStatus;
      priority?: TicketPriority;
      assignedAdminId?: string | null;
      resolutionNote?: string | null;
      resolved?: boolean;
    },
  ): Promise<TicketRow | null>;
  recordEvent(input: { id: string; ticketId: string; adminId: string; action: TicketEventAction; note?: string | null }): Promise<TicketEventRow>;
}

const TICKET_COLUMNS = `id, user_id AS "userId", subject, category, priority, status,
  assigned_admin_id AS "assignedAdminId", resolution_note AS "resolutionNote",
  created_at AS "createdAt", updated_at AS "updatedAt", resolved_at AS "resolvedAt"`;

const MESSAGE_COLUMNS = `id, ticket_id AS "ticketId", author_type AS "authorType", author_id AS "authorId", body, created_at AS "createdAt"`;

export class PgSupportRepository implements SupportRepository {
  constructor(private readonly pool: Pool) {}

  private async one<T>(query: string, params: unknown[]): Promise<T | null> {
    const res = await this.pool.query(query, params);
    return (res.rows[0] as T) ?? null;
  }

  async createTicket(input: {
    id: string;
    userId: string;
    subject: string;
    category: TicketCategory;
    priority: TicketPriority;
    body: string;
  }): Promise<TicketRow> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<TicketRow>(
        `INSERT INTO support_tickets (id, user_id, subject, category, priority, status)
         VALUES ($1, $2, $3, $4, $5, 'open')
         RETURNING ${TICKET_COLUMNS}`,
        [input.id, input.userId, input.subject, input.category, input.priority],
      );
      const row = res.rows[0];
      if (!row) throw new Error("createTicket returned no row");
      await client.query(
        `INSERT INTO support_messages (id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'player', $3, $4)`,
        [randomUUID(), input.id, input.userId, input.body],
      );
      await client.query("COMMIT");
      return row;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getTicket(id: string): Promise<TicketRow | null> {
    return this.one<TicketRow>(`SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = $1`, [id]);
  }

  async listTicketsByUser(userId: string, limit: number): Promise<TicketRow[]> {
    const res = await this.pool.query<TicketRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`,
      [userId, limit],
    );
    return res.rows;
  }

  async listTicketsAgent(filter: { status?: TicketStatus; priority?: TicketPriority; limit: number }): Promise<TicketRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.priority) {
      params.push(filter.priority);
      where.push(`priority = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    params.push(filter.limit);
    const res = await this.pool.query<TicketRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets ${whereSql} ORDER BY updated_at DESC LIMIT $${params.length}`,
      params,
    );
    return res.rows;
  }

  async listMessages(ticketId: string): Promise<MessageRow[]> {
    const res = await this.pool.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM support_messages WHERE ticket_id = $1 ORDER BY created_at ASC`,
      [ticketId],
    );
    return res.rows;
  }

  async addMessage(input: { id: string; ticketId: string; authorType: MessageAuthorType; authorId: string; body: string }): Promise<MessageRow> {
    const [row, touch] = await Promise.all([
      this.one<MessageRow>(
        `INSERT INTO support_messages (id, ticket_id, author_type, author_id, body) VALUES ($1, $2, $3, $4, $5)
         RETURNING ${MESSAGE_COLUMNS}`,
        [input.id, input.ticketId, input.authorType, input.authorId, input.body],
      ),
      this.pool.query(`UPDATE support_tickets SET updated_at = now() WHERE id = $1`, [input.ticketId]),
    ]);
    void touch;
    if (!row) throw new Error("addMessage returned no row");
    return row;
  }

  async updateTicket(
    id: string,
    patch: {
      status?: TicketStatus;
      priority?: TicketPriority;
      assignedAdminId?: string | null;
      resolutionNote?: string | null;
      resolved?: boolean;
    },
  ): Promise<TicketRow | null> {
    const row = await this.one<TicketRow>(
      `UPDATE support_tickets
          SET status = COALESCE($2, status),
              priority = COALESCE($3, priority),
              assigned_admin_id = CASE WHEN $4::boolean THEN $5 ELSE assigned_admin_id END,
              resolution_note = COALESCE($6, resolution_note),
              resolved_at = CASE WHEN $7::boolean THEN now() ELSE resolved_at END,
              updated_at = now()
        WHERE id = $1
        RETURNING ${TICKET_COLUMNS}`,
      [
        id,
        patch.status ?? null,
        patch.priority ?? null,
        patch.assignedAdminId !== undefined,
        patch.assignedAdminId ?? null,
        patch.resolutionNote ?? null,
        patch.resolved ?? false,
      ],
    );
    return row;
  }

  async recordEvent(input: { id: string; ticketId: string; adminId: string; action: TicketEventAction; note?: string | null }): Promise<TicketEventRow> {
    const row = await this.one<TicketEventRow>(
      `INSERT INTO support_ticket_events (id, ticket_id, admin_id, action, note) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, ticket_id AS "ticketId", admin_id AS "adminId", action, note, created_at AS "createdAt"`,
      [input.id, input.ticketId, input.adminId, input.action, input.note ?? null],
    );
    if (!row) throw new Error("recordEvent returned no row");
    return row;
  }
}

