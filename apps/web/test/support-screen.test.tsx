// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { SupportScreen } from "../src/features/support/support-screen.js";
import { endpoints, type SupportTicketDetail, type SupportTicketSummary } from "../src/api/client.js";

/**
 * The player support surface, rendered.
 *
 * The support backend (gateway -> support service) shipped with a complete player
 * surface — open, list, read own ticket, reply — but nothing in `apps/web` called it and
 * there was no screen for it. These tests pin the client half of that contract: the queue
 * loads, an empty queue is a real empty state, an unreadable queue fails closed, tickets
 * can be opened and replied to.
 *
 * The failure that matters most is the fail-closed one. A player with no tickets and a
 * player whose queue could not be read must never be offered the same "no tickets" surface,
 * because the second is a service outage masquerading as a product answer.
 */

vi.mock("../src/api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../src/api/client.js")>(
    "../src/api/client.js",
  );
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      supportTickets: vi.fn(),
      supportTicket: vi.fn(),
      createSupportTicket: vi.fn(),
      supportReply: vi.fn(),
    },
  };
});

const supportTickets = endpoints.supportTickets as unknown as ReturnType<typeof vi.fn>;
const supportTicket = endpoints.supportTicket as unknown as ReturnType<typeof vi.fn>;
const createSupportTicket = endpoints.createSupportTicket as unknown as ReturnType<typeof vi.fn>;
const supportReply = endpoints.supportReply as unknown as ReturnType<typeof vi.fn>;

function ticketSummary(over: Partial<SupportTicketSummary> = {}): SupportTicketSummary {
  return {
    id: "ticket-1",
    userId: "user-1",
    subject: "Deposit not credited",
    category: "payment",
    priority: "normal",
    status: "open",
    assignedAdminId: null,
    resolutionNote: null,
    createdAt: "2026-11-06T00:00:00.000Z",
    updatedAt: "2026-11-06T00:00:00.000Z",
    resolvedAt: null,
    ...over,
  };
}

function ticketDetail(over: Partial<SupportTicketDetail> = {}): SupportTicketDetail {
  return {
    ticket: ticketSummary(),
    messages: [
      {
        id: "msg-1",
        ticketId: "ticket-1",
        authorType: "player",
        authorId: "user-1",
        body: "Paid two hours ago.",
        createdAt: "2026-11-06T00:00:00.000Z",
      },
    ],
    ...over,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <SupportScreen />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  supportTickets.mockResolvedValue({ tickets: [] as SupportTicketSummary[] });
  supportTicket.mockResolvedValue(ticketDetail());
  createSupportTicket.mockResolvedValue({
    ticket: ticketSummary(),
    messages: [ticketDetail().messages[0]],
  });
  supportReply.mockResolvedValue({
    message: {
      id: "msg-2",
      ticketId: "ticket-1",
      authorType: "agent",
      authorId: "admin-1",
      body: "We are reviewing this.",
      createdAt: "2026-11-06T01:00:00.000Z",
    },
  });
});

afterEach(() => cleanup());

describe("player support tickets", () => {
  it("lists the player's own tickets", async () => {
    supportTickets.mockResolvedValue({
      tickets: [ticketSummary()],
    });
    renderPage();
    expect(await screen.findByTestId("ticket-ticket-1")).toBeTruthy();
    expect(screen.getByText("Deposit not credited")).toBeTruthy();
    expect(supportTickets).toHaveBeenCalled();
  });

  it("shows a real empty state when the player has no tickets", async () => {
    renderPage();
    expect(await screen.findByText(/No tickets yet/i)).toBeTruthy();
    expect(screen.queryByTestId("ticket-ticket-1")).toBeNull();
  });

  it("fails closed rather than rendering an empty queue when the list cannot be read", async () => {
    supportTickets.mockRejectedValue(new Error("gateway unavailable"));
    renderPage();
    const alert = await screen.findByText(/gateway unavailable/i);
    expect(alert).toBeTruthy();
    expect(screen.queryByTestId("ticket-ticket-1")).toBeNull();
  });

  it("creates a ticket and opens its thread", async () => {
    supportTickets.mockResolvedValue({ tickets: [] });
    createSupportTicket.mockResolvedValue({
      ticket: ticketSummary({ id: "ticket-2", subject: "Cannot log in" }),
      messages: [ticketDetail().messages[0]],
    });
    supportTicket.mockResolvedValue(
      ticketDetail({ ticket: ticketSummary({ id: "ticket-2", subject: "Cannot log in" }) }),
    );
    renderPage();

    fireEvent.click(await screen.findByTestId("new-ticket"));
    fireEvent.change(screen.getByTestId("new-subject"), { target: { value: "Cannot log in" } });
    fireEvent.change(screen.getByTestId("new-body"), { target: { value: "Login loops forever." } });
    fireEvent.click(screen.getByTestId("submit-ticket"));

    await waitFor(() => expect(createSupportTicket).toHaveBeenCalled());
    expect(createSupportTicket).toHaveBeenCalledWith({
      subject: "Cannot log in",
      category: "account",
      priority: "normal",
      body: "Login loops forever.",
    });
    await waitFor(() => expect(supportTicket).toHaveBeenCalledWith("ticket-2"));
    expect(await screen.findByTestId("send-reply")).toBeTruthy();
  });

  it("replies on a ticket and shows the new agent message", async () => {
    supportTickets.mockResolvedValue({ tickets: [ticketSummary()] });
    supportTicket.mockResolvedValue(ticketDetail());
    renderPage();

    fireEvent.click(await screen.findByTestId("ticket-ticket-1"));
    await waitFor(() => expect(screen.getByTestId("send-reply")).toBeTruthy());

    fireEvent.change(screen.getByTestId("reply-body"), { target: { value: "We are reviewing this." } });
    fireEvent.click(screen.getByTestId("send-reply"));

    await waitFor(() => expect(supportReply).toHaveBeenCalledWith("ticket-1", "We are reviewing this."));
    expect(await screen.findByText("We are reviewing this.")).toBeTruthy();
  });

  it("surfaces a reply rejection instead of claiming success", async () => {
    supportTickets.mockResolvedValue({ tickets: [ticketSummary({ status: "resolved" })] });
    supportTicket.mockResolvedValue(ticketDetail({ ticket: ticketSummary({ status: "resolved" }) }));
    supportReply.mockRejectedValue(new Error("ticket is closed"));
    renderPage();

    fireEvent.click(await screen.findByTestId("ticket-ticket-1"));
    await waitFor(() => expect(screen.getByTestId("send-reply")).toBeTruthy());
    fireEvent.change(screen.getByTestId("reply-body"), { target: { value: "Adding detail." } });
    fireEvent.click(screen.getByTestId("send-reply"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/ticket is closed/i);
  });
});
