import type {
  MessageRow,
  SupportRepository,
  TicketEventAction,
  TicketEventRow,
  TicketRow,
} from "../src/repo.js";

/**
 * In-memory repository over the real interface. Unlike a permissive mock, a
 * missing method is a hard failure, and id lookups behave like SQL (most
 * recent first on list endpoints).
 */
export class FakeSupportRepository implements SupportRepository {
  tickets: TicketRow[] = [];
  messages: MessageRow[] = [];
  events: TicketEventRow[] = [];

  async createTicket(input: {
    id: string;
    userId: string;
    subject: string;
    category: TicketRow["category"];
    priority: TicketRow["priority"];
    body: string;
  }): Promise<TicketRow> {
    const now = new Date().toISOString();
    const row: TicketRow = {
      id: input.id,
      userId: input.userId,
      subject: input.subject,
      category: input.category,
      priority: input.priority,
      status: "open",
      assignedAdminId: null,
      resolutionNote: null,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
    };
    this.tickets.push(row);
    this.messages.push({
      id: `msg-${input.id}`,
      ticketId: input.id,
      authorType: "player",
      authorId: input.userId,
      body: input.body,
      createdAt: now,
    });
    return row;
  }

  async getTicket(id: string): Promise<TicketRow | null> {
    return this.tickets.find((t) => t.id === id) ?? null;
  }

  async listTicketsByUser(userId: string, limit: number): Promise<TicketRow[]> {
    return this.tickets
      .filter((t) => t.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  async listTicketsAgent(filter: { status?: TicketRow["status"]; priority?: TicketRow["priority"]; limit: number }): Promise<TicketRow[]> {
    let rows = this.tickets;
    if (filter.status) rows = rows.filter((t) => t.status === filter.status);
    if (filter.priority) rows = rows.filter((t) => t.priority === filter.priority);
    return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, filter.limit);
  }

  async listMessages(ticketId: string): Promise<MessageRow[]> {
    return this.messages.filter((m) => m.ticketId === ticketId);
  }

  async addMessage(input: { id: string; ticketId: string; authorType: MessageRow["authorType"]; authorId: string; body: string }): Promise<MessageRow> {
    const row: MessageRow = {
      id: input.id,
      ticketId: input.ticketId,
      authorType: input.authorType,
      authorId: input.authorId,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    this.messages.push(row);
    const ticket = this.tickets.find((t) => t.id === input.ticketId);
    if (ticket) ticket.updatedAt = row.createdAt;
    return row;
  }

  async updateTicket(
    id: string,
    patch: {
      status?: TicketRow["status"];
      priority?: TicketRow["priority"];
      assignedAdminId?: string | null;
      resolutionNote?: string | null;
      resolved?: boolean;
    },
  ): Promise<TicketRow | null> {
    const ticket = this.tickets.find((t) => t.id === id);
    if (!ticket) return null;
    if (patch.status !== undefined) ticket.status = patch.status;
    if (patch.priority !== undefined) ticket.priority = patch.priority;
    if (patch.assignedAdminId !== undefined) ticket.assignedAdminId = patch.assignedAdminId;
    if (patch.resolutionNote !== undefined) ticket.resolutionNote = patch.resolutionNote;
    if (patch.resolved) ticket.resolvedAt = new Date().toISOString();
    ticket.updatedAt = new Date().toISOString();
    return ticket;
  }

  async recordEvent(input: { id: string; ticketId: string; adminId: string; action: TicketEventAction; note?: string | null }): Promise<TicketEventRow> {
    const row: TicketEventRow = {
      id: input.id,
      ticketId: input.ticketId,
      adminId: input.adminId,
      action: input.action,
      note: input.note ?? null,
      createdAt: new Date().toISOString(),
    };
    this.events.push(row);
    return row;
  }
}
