import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Input, SectionTitle, Select, Skeleton } from "@gp/ui";
import type { BadgeTone } from "@gp/ui";

import { endpoints, type SupportTicketDetail, type SupportTicketSummary } from "../../api/client.js";

/**
 * Player-facing support tickets.
 *
 * The support surface this screen calls (`/v1/support/tickets*`) was built service-first
 * and wired gateway-first: the gateway proxied the paths and the service implemented the
 * full player state machine (open -> pending on agent reply, resolve requires a note,
 * escalation ladder, closed refuses replies). But the player app itself had no screen, no
 * endpoint calls and no navigation entry, so the entire feature was unreachable from the
 * player's point of view — the backend half of the arc shipped while the front half did not.
 *
 * This screen closes that gap, following the same shape as the responsible-gambling screen:
 * a `useCallback`-loaded queue through the api client, fail-closed error states (an
 * unreadable queue must never render as an empty one), and every action surfaced through
 * the service's own errors rather than papered over.
 */

const CATEGORIES = ["account", "payment", "game", "responsible_gaming", "other"] as const;
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

const CATEGORY_LABELS: Record<string, string> = {
  account: "Account",
  payment: "Payment",
  game: "Game",
  responsible_gaming: "Responsible gaming",
  other: "Other",
};
const PRIORITY_LABELS: Record<string, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

function statusTone(status: string): BadgeTone {
  switch (status) {
    case "open":
      return "info";
    case "pending":
      return "warning";
    case "resolved":
      return "success";
    case "closed":
      return "neutral";
    default:
      return "neutral";
  }
}

function priorityTone(priority: string): BadgeTone {
  switch (priority) {
    case "low":
      return "neutral";
    case "normal":
      return "info";
    case "high":
      return "warning";
    case "urgent":
      return "danger";
    default:
      return "neutral";
  }
}

export function SupportScreen() {
  const [tickets, setTickets] = useState<SupportTicketSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SupportTicketDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState<string>(CATEGORIES[0]);
  const [priority, setPriority] = useState<string>(PRIORITIES[1]);
  const [body, setBody] = useState("");

  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await endpoints.supportTickets();
      setTickets(res.tickets);
    } catch (err) {
      // deliberately fail closed: an unreadable queue must never render as an empty
      // one, because "no tickets" and "cannot read tickets" read very differently to
      // a player staring at a bet that just vanished.
      setLoadError(err instanceof Error ? err.message : "support tickets could not be loaded");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    setDetailError(null);
    endpoints
      .supportTicket(selectedId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((e) => {
        if (cancelled) return;
        setDetailError(e instanceof Error ? e.message : "ticket could not be loaded");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  async function submitTicket(): Promise<void> {
    if (subject.trim().length < 3) {
      setError("A subject of at least 3 characters is required.");
      return;
    }
    if (!body.trim()) {
      setError("Please describe what happened.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await endpoints.createSupportTicket({
        subject: subject.trim(),
        category,
        priority,
        body: body.trim(),
      });
      setCreateOpen(false);
      setSubject("");
      setBody("");
      // land on the fresh ticket's thread so the player sees their own opening message
      setSelectedId(created.ticket.id);
      setNotice("Ticket opened. The support team will follow up here.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "the ticket could not be created");
    } finally {
      setBusy(false);
    }
  }

  async function sendReply(): Promise<void> {
    if (!selectedId || !reply.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await endpoints.supportReply(selectedId, reply.trim());
      setReply("");
      setDetail((d) => (d ? { ...d, messages: [...d.messages, res.message] } : d));
      await load();
      setNotice("Reply sent. The ticket stays open while the team works it.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "the reply could not be sent");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <section className="mx-auto w-full max-w-2xl p-4" aria-labelledby="support-heading">
        <h1 id="support-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Support
        </h1>
        <ErrorState message={loadError} onRetry={() => void load()} />
      </section>
    );
  }

  if (!tickets) {
    return (
      <section className="mx-auto w-full max-w-2xl p-4" aria-labelledby="support-heading">
        <h1 id="support-heading" className="text-xl font-bold text-[var(--text-2xl)]">
          Support
        </h1>
        <Skeleton className="mt-6 h-20" />
      </section>
    );
  }

  return (
    <section className="mx-auto w-full max-w-2xl p-4" aria-labelledby="support-heading">
      <h1 id="support-heading" className="text-xl font-bold text-[var(--text-2xl)]">
        Support
      </h1>
      <p className="mt-2 text-sm text-[var(--text-muted)]">
        Something broke, or did a bet feel off? Open a ticket and follow it here — the support team
        replies in-thread.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 text-sm text-[var(--success)]">
          {notice}
        </p>
      ) : null}

      {selectedId ? (
        detail ? (
          <Card className="mt-4 p-4">
            <SectionTitle
              action={
                <Badge tone={statusTone(detail.ticket.status)}>{detail.ticket.status}</Badge>
              }
            >
              Ticket {detail.ticket.id.slice(0, 8)}
            </SectionTitle>
            <p className="text-[var(--text-sm)] font-semibold">{detail.ticket.subject}</p>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
              {CATEGORY_LABELS[detail.ticket.category] ?? detail.ticket.category} · priority{" "}
              {PRIORITY_LABELS[detail.ticket.priority] ?? detail.ticket.priority} · opened{" "}
              {detail.ticket.createdAt}
            </p>

            <div className="mt-3 flex flex-col gap-2">
              {detail.messages.map((m) => (
                <div
                  key={m.id}
                  className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3"
                >
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                    {m.authorType === "agent" ? "Support" : "You"} · {m.createdAt}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-[var(--text-sm)]">{m.body}</p>
                </div>
              ))}
            </div>

            {detail.ticket.status === "resolved" || detail.ticket.status === "closed" ? (
              <p className="mt-3 text-sm text-[var(--text-muted)]">
                This ticket is {detail.ticket.status}. The support team closed it out.
              </p>
            ) : null}

            <div className="mt-3 flex flex-col gap-2">
              <label className="text-xs text-[var(--text-muted)]">
                Reply to the support team
                <textarea
                  data-testid="reply-body"
                  className="mt-1 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-sm"
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder="Add detail, screenshots notes, whatever helps"
                  rows={3}
                />
              </label>
              <Button
                onClick={() => void sendReply()}
                loading={busy}
                disabled={!reply.trim()}
                data-testid="send-reply"
              >
                Send reply
              </Button>
              <Button variant="ghost" onClick={() => setSelectedId(null)} data-testid="back-to-tickets">
                Back to my tickets
              </Button>
            </div>
          </Card>
        ) : (
          <p role="alert" className="mt-4 text-sm text-[var(--danger)]">
            {detailError}
          </p>
        )
      ) : (
        <>
          <div className="mt-4 flex items-center justify-between">
            <SectionTitle>Your tickets</SectionTitle>
            <Button variant="ghost" onClick={() => setCreateOpen((v) => !v)} data-testid="new-ticket">
              {createOpen ? "Close" : "New ticket"}
            </Button>
          </div>

          {createOpen ? (
            <Card className="mt-3 p-4">
              <SectionTitle>Open a ticket</SectionTitle>
              <div className="mt-3 flex flex-col gap-2">
                <Input
                  label="Subject"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Deposit not credited"
                  data-testid="new-subject"
                />
                <Select
                  label="Category"
                  value={category}
                  onChange={setCategory}
                  options={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] ?? c }))}
                />
                <Select
                  label="Priority"
                  value={priority}
                  onChange={setPriority}
                  options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABELS[p] ?? p }))}
                />
                <label className="text-xs text-[var(--text-muted)]">
                  Description
                  <textarea
                    data-testid="new-body"
                    className="mt-1 w-full rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-sm"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="What happened, when, how much…"
                    rows={4}
                  />
                </label>
              </div>
              <div className="mt-3 flex gap-2">
                <Button
                  onClick={() => void submitTicket()}
                  loading={busy}
                  disabled={subject.trim().length < 3 || !body.trim()}
                  data-testid="submit-ticket"
                >
                  Submit ticket
                </Button>
                <Button variant="ghost" onClick={() => setCreateOpen(false)}>
                  Cancel
                </Button>
              </div>
            </Card>
          ) : null}

          {tickets.length === 0 ? (
            <EmptyState
              icon="🎧"
              title="No tickets yet"
              message="Open one and the support team will pick it up from here."
            />
          ) : (
            <Card className="mt-3">
              {tickets.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`ticket-${t.id}`}
                  onClick={() => void setSelectedId(t.id)}
                  className="flex w-full flex-col gap-1 border-b border-[var(--border)] p-3 text-left last:border-0 hover:bg-[var(--surface-2)]"
                >
                  <span className="flex items-center gap-2">
                    <span className="text-[var(--text-sm)] font-semibold">{t.subject}</span>
                    <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                    <Badge tone={priorityTone(t.priority)}>{t.priority}</Badge>
                  </span>
                  <span className="text-[var(--text-xs)] text-[var(--text-muted)]">
                    {CATEGORY_LABELS[t.category] ?? t.category} · priority{" "}
                    {PRIORITY_LABELS[t.priority] ?? t.priority}
                  </span>
                </button>
              ))}
            </Card>
          )}
        </>
      )}
    </section>
  );
}
