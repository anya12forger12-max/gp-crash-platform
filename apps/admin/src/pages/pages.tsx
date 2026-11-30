import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useSelector, useDispatch } from "react-redux";
import { Button, Card, Dialog, SectionTitle, Stat, Skeleton, ErrorState, EmptyState, ConfirmDialog, Input, Badge } from "@gp/ui";
import { LogOut } from "lucide-react";
import { ADMIN_PAGES, adminApi, can, setAdminToken, stepUpTotp } from "../api.js";
import type { AdminLoginResponse } from "../api.js";
import type { AdminRootState } from "../admin-store.js";
import { login, logout } from "../admin-store.js";

const ENV = import.meta.env.VITE_ENV ?? "STAGING";

/** 06_FRONTEND.md Part 5: 30-minute idle session, warning at 28 minutes. */
export const ADMIN_IDLE_WARNING_MS = 28 * 60_000;
export const ADMIN_IDLE_LOGOUT_MS = 30 * 60_000;
/** The token itself can expire earlier than the idle window (service TTL). */
export const ADMIN_EXPIRY_WARNING_MS = 2 * 60_000;

function messageOf(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export type AdminSessionNotice = "idle" | "expiry" | null;

/**
 * Pure idle/expiry decision, kept separate from the timers so the 28/30-minute
 * rule can be tested without waiting half an hour.
 */
export function adminSessionNotice(
  now: number,
  lastActivityAt: number,
  expiresAt: number | null,
): AdminSessionNotice {
  if (expiresAt !== null && expiresAt - now <= ADMIN_EXPIRY_WARNING_MS) return "expiry";
  if (now - lastActivityAt >= ADMIN_IDLE_WARNING_MS) return "idle";
  return null;
}

/**
 * A visible session guard. It does not extend the JWT -- admin-risk is the only
 * issuer -- but a benign authenticated read proves the token still works and
 * resets the idle clock. A failed read signs the operator out locally.
 */
export function AdminSessionGuard({
  expiresAt,
  onLogout,
}: {
  expiresAt: number | null;
  onLogout: (reason: string) => void;
}) {
  const lastActivityAt = useRef(Date.now());
  const [notice, setNotice] = useState<AdminSessionNotice>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const touch = () => {
      lastActivityAt.current = Date.now();
      setNotice(null);
    };
    const events = ["pointerdown", "keydown"] as const;
    for (const event of events) window.addEventListener(event, touch, { passive: true });
    const timer = window.setInterval(() => {
      const now = Date.now();
      const next = adminSessionNotice(now, lastActivityAt.current, expiresAt);
      setNotice(next);
      if (
        now - lastActivityAt.current >= ADMIN_IDLE_LOGOUT_MS ||
        (expiresAt !== null && now >= expiresAt)
      ) {
        onLogout(expiresAt !== null && now >= expiresAt
          ? "Your admin session expired. Sign in again to continue."
          : "Your admin session ended after 30 minutes of inactivity.");
      }
    }, 5_000);
    return () => {
      window.clearInterval(timer);
      for (const event of events) window.removeEventListener(event, touch);
    };
  }, [expiresAt, onLogout]);

  async function staySignedIn(): Promise<void> {
    setBusy(true);
    try {
      await adminApi("/v1/admin/dashboard");
      lastActivityAt.current = Date.now();
      setNotice(null);
    } catch {
      onLogout("Your admin session is no longer valid. Sign in again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={notice !== null}
      onClose={() => setNotice(null)}
      title={notice === "expiry" ? "Session expiring" : "Still there?"}
      actions={
        <>
          <Button variant="ghost" onClick={() => onLogout("You have been signed out.")}>
            Sign out
          </Button>
          <Button loading={busy} disabled={busy} onClick={() => void staySignedIn()}>
            Continue session
          </Button>
        </>
      }
    >
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
        {notice === "expiry"
          ? "Your admin token is about to expire. Continue to confirm the session is still valid."
          : "You have been idle for 28 minutes. You will be signed out at 30 minutes."}
      </p>
    </Dialog>
  );
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { role, adminId, email, expiresAt } = useSelector((s: AdminRootState) => s.admin);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const finishLogout = useCallback((reason?: string) => {
    setAdminToken(null);
    dispatch(logout());
    navigate("/login", reason ? { state: { reason } } : undefined);
  }, [dispatch, navigate]);
  const onSessionEnd = useCallback((reason: string) => finishLogout(reason), [finishLogout]);
  if (!role) return null;
  return (
    <div className="flex min-h-screen bg-[var(--bg)]">
      <aside className="w-56 border-r border-[var(--border)] bg-[var(--surface)] p-3">
        <p className="mb-3 px-2 text-[var(--text-lg)] font-extrabold">
          GP<span style={{ color: "var(--primary)" }}>ADMIN</span>
        </p>
        <Badge tone={ENV === "PRODUCTION" ? "danger" : "warning"} className="mb-3">{ENV}</Badge>
        <nav className="flex flex-col gap-1">
          {ADMIN_PAGES.filter((p) => can(p.roles, role)).map((p) => (
            <button
              key={p.path}
              type="button"
              onClick={() => navigate(p.path)}
              className={[
                "flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] px-3 text-left text-[var(--text-sm)] font-semibold",
                location.pathname === p.path ? "bg-[var(--primary)] text-white" : "hover:bg-[var(--surface-2)]",
              ].join(" ")}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <p className="mt-4 px-2 text-[var(--text-xs)] text-[var(--text-muted)]">{email ?? adminId} · {role}</p>
        <Button
          variant="ghost"
          fullWidth
          onClick={async () => {
            try {
              await adminApi("/v1/admin/auth/logout", { method: "POST" });
            } catch {
              // clear local state even if the gateway is unreachable; the token
              // expiry is the backstop
            }
            finishLogout();
          }}
        >
          <LogOut size={16} /> Logout
        </Button>
      </aside>
      <main className="flex-1 p-4">{children}</main>
      <AdminSessionGuard expiresAt={expiresAt} onLogout={onSessionEnd} />
    </div>
  );
}

export function OverviewPage() {
  const [data, setData] = useState<Record<string, string | number | null> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminApi<Record<string, string | number | null>>("/v1/admin/dashboard")
      .then(setData).catch((e) => setError(e instanceof Error ? e.message : "Could not load dashboard"));
  }, []);
  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;
  if (!data) return <div className="flex flex-col gap-3">{[0,1,2,3].map(i => <Skeleton key={i} className="h-20" />)}</div>;
  const stats: Array<[string, string | number | null]> = [
    ["Online users", data.activeUsers ?? null],
    ["Online sockets", data.onlineSockets ?? null],
    ["Live bets", data.liveBets ?? null],
    ["Current round", data.currentRound ?? null],
    ["Staked this round", data.stakedThisRound ?? null],
    ["Deposits today", data.depositsToday ?? null],
    ["Withdrawals today", data.withdrawalsToday ?? null],
    ["Pending withdrawals", data.pendingWithdrawals ?? null],
    ["Open risk flags", data.openRiskFlags ?? null],
  ];
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Overview</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map(([label, v]) => <Stat key={label} label={label} value={v ?? "—"} />)}
      </div>
    </div>
  );
}

export function ExposurePage() {
  const [data, setData] = useState<{ roundId: string | null; totalExposure: string; activeBets: number; liveExposure: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => adminApi<{ roundId: string | null; totalExposure: string; activeBets: number; liveExposure: string | null }>("/v1/admin/exposure").then(setData).catch((e) => setError(e instanceof Error ? e.message : "Could not load exposure"));
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;
  if (!data) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Live exposure</SectionTitle>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Round" value={data.roundId ?? "—"} />
        <Stat label="Exposure now" value={data.totalExposure} />
        <Stat label="Live exposure" value={data.liveExposure ?? "—"} />
      </div>
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Active bets: {data.activeBets} — refreshes every 5s.</p>
    </div>
  );
}

export function WithdrawalsPage() {
  const [items, setItems] = useState<Array<{ id: string; userId: string; amount: string; method: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ id: string; approve: boolean } | null>(null);
  const load = () => adminApi<{ withdrawals: Array<{ id: string; userId: string; amount: string; method: string; status: string }> }>("/v1/admin/withdrawals?status=pending").then((r) => setItems(r.withdrawals ?? [])).catch((e) => setError(messageOf(e, "Could not load withdrawals")));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={() => { setError(null); void load(); }} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Withdrawals — pending</SectionTitle>
      {actionError ? <p role="alert" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">{actionError}</p> : null}
      {items.length === 0 ? <EmptyState icon="🏦" title="No pending withdrawals" /> : (
        <Card>
          {items.map((w) => (
            <div key={w.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <div className="flex-1"><p className="text-[var(--text-sm)]">{w.id}</p><p className="text-[var(--text-xs)] text-[var(--text-muted)]">{w.amount} · {w.method}</p></div>
              <Button size="sm" disabled={busy} onClick={() => { setActionError(null); setPending({ id: w.id, approve: true }); }}>Approve</Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => { setActionError(null); setPending({ id: w.id, approve: false }); }}>Reject</Button>
            </div>
          ))}
        </Card>
      )}
      <ConfirmDialog
        open={!!pending}
        onClose={() => { if (!busy) setPending(null); }}
        title={pending?.approve ? "Approve withdrawal" : "Reject withdrawal"}
        body="This action is written to the hash-chained audit log."
        confirmLabel={pending?.approve ? "Approve" : "Reject"}
        loading={busy}
        onConfirm={async () => {
          if (!pending || busy) return;
          setBusy(true);
          setActionError(null);
          try {
            await adminApi(`/v1/admin/withdrawals/${encodeURIComponent(pending.id)}/${pending.approve ? "approve" : "reject"}`, {
              method: "POST",
              headers: { "x-totp": await stepUpTotp() },
            });
            setPending(null);
            await load();
          } catch (e) {
            // The dialog stays open on failure so the operator can retry or
            // close it; only success clears and refreshes the queue.
            setActionError(messageOf(e, "Could not update the withdrawal"));
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

export function RiskFlagsPage() {
  const [items, setItems] = useState<Array<{ id: string; userId: string; type: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const load = () => adminApi<{ flags: Array<{ id: string; userId: string; type: string; status: string }> }>("/v1/admin/risk/flags").then((r) => setItems(r.flags ?? [])).catch((e) => setError(messageOf(e, "Could not load flags")));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={() => { setError(null); void load(); }} />;
  if (!items) return <Skeleton className="h-40" />;
  const review = async (id: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      await adminApi(`/v1/admin/risk/flags/${encodeURIComponent(id)}`, { method: "PATCH", body: { status: "reviewed" } });
      await load();
    } catch (e) {
      setActionError(messageOf(e, "Could not mark the flag reviewed"));
    } finally {
      setBusyId(null);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Risk flags</SectionTitle>
      {actionError ? <p role="alert" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">{actionError}</p> : null}
      {items.length === 0 ? <EmptyState icon="🛡️" title="No open flags" /> : (
        <Card>
          {items.map((f) => (
            <div key={f.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <div className="flex-1"><p className="text-[var(--text-sm)]">{f.type}</p><p className="text-[var(--text-xs)] text-[var(--text-muted)]">{f.userId} · {f.status}</p></div>
              <Button size="sm" variant="ghost" loading={busyId === f.id} disabled={busyId !== null} onClick={() => void review(f.id)}>Mark reviewed</Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

export function UsersPage() {
  const [q, setQ] = useState("");
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setError(null);
    setActionError(null);
    try {
      const r = await adminApi<Record<string, unknown>>(`/v1/admin/users/${encodeURIComponent(q.trim())}`);
      setDetail(r);
    } catch (e) {
      setError(messageOf(e, "Could not load user"));
    } finally {
      setBusy(false);
    }
  };
  const mutate = async (suffix: string, body: unknown | undefined, label: string) => {
    const id = q.trim();
    if (!id || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await adminApi(`/v1/admin/users/${encodeURIComponent(id)}/${suffix}`, body === undefined ? { method: "POST" } : { method: "PATCH", body });
      // Only refresh the detail after the mutation has actually succeeded.
      setDetail(await adminApi<Record<string, unknown>>(`/v1/admin/users/${encodeURIComponent(id)}`));
    } catch (e) {
      setActionError(messageOf(e, label));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Users</SectionTitle>
      <div className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="User ID" aria-label="User ID" className="h-12 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3" />
        <Button loading={busy} onClick={() => void search()}>Search</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void search()} /> : null}
      {actionError ? <p role="alert" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">{actionError}</p> : null}
      {detail ? (
        <Card className="p-4">
          <pre className="overflow-auto text-[var(--text-xs)]">{JSON.stringify(detail, null, 2)}</pre>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void mutate("status", { status: "suspended" }, "Could not suspend the user")}>Suspend</Button>
            <Button size="sm" disabled={busy} onClick={() => void mutate("status", { status: "active" }, "Could not activate the user")}>Activate</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate("logout-all", undefined, "Could not force logout")}>Force logout</Button>
          </div>
        </Card>
      ) : <EmptyState icon="👤" title="Search by user ID" message="Detail shows devices, bets, payments and wallet." />}
    </div>
  );
}

export function ConfigPage() {
  const [rows, setRows] = useState<Array<{ key: string; value: unknown }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ key: string; value: string } | null>(null);
  const load = () => adminApi<{ config: Record<string, unknown> }>("/v1/admin/config")
    .then((r) => setRows(Object.entries(r.config ?? {}).map(([key, value]) => ({ key, value }))))
    .catch((e) => setError(messageOf(e, "Could not load config")));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={() => { setError(null); void load(); }} />;
  if (!rows) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Platform config</SectionTitle>
      {actionError ? <p role="alert" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">{actionError}</p> : null}
      <Card>
        {rows.map((r) => (
          <div key={r.key} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
            <code className="flex-1 text-[var(--text-sm)]">{r.key}</code>
            <code className="text-[var(--text-xs)] text-[var(--text-muted)]">{JSON.stringify(r.value)}</code>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setActionError(null); setEdit({ key: r.key, value: JSON.stringify(r.value) }); }}>Edit</Button>
          </div>
        ))}
      </Card>
      <ConfirmDialog
        open={!!edit}
        onClose={() => { if (!busy) setEdit(null); }}
        title={`Update ${edit?.key ?? ""}`}
        body="A diff preview is shown in the audit log. This publishes config.updated."
        confirmLabel="Save"
        loading={busy}
        onConfirm={async () => {
          if (!edit || busy) return;
          let parsed: unknown = edit.value;
          try { parsed = JSON.parse(edit.value); } catch { parsed = edit.value; }
          setBusy(true);
          setActionError(null);
          try {
            await adminApi(`/v1/admin/config/${encodeURIComponent(edit.key)}`, {
              method: "PATCH",
              body: { value: parsed },
              headers: { "x-totp": await stepUpTotp() },
            });
            setEdit(null);
            await load();
          } catch (e) {
            setActionError(messageOf(e, "Could not save the config change"));
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

export function BundlesPage() {
  const [items, setItems] = useState<Array<{ id: number; version: string; active: boolean }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const load = () => adminApi<{ bundles: Array<{ id: number; version: string; active: boolean }> }>("/v1/admin/bundles").then((r) => setItems(r.bundles ?? [])).catch((e) => setError(messageOf(e, "Could not load bundles")));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={() => { setError(null); void load(); }} />;
  if (!items) return <Skeleton className="h-40" />;
  const toggle = async (id: number, active: boolean) => {
    setBusyId(id);
    setActionError(null);
    try {
      await adminApi(`/v1/admin/bundles/${encodeURIComponent(String(id))}`, {
        method: "PATCH",
        body: { active: !active },
        headers: { "x-totp": await stepUpTotp() },
      });
      await load();
    } catch (e) {
      setActionError(messageOf(e, "Could not change the bundle state"));
    } finally {
      setBusyId(null);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>OTA bundles</SectionTitle>
      {actionError ? <p role="alert" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">{actionError}</p> : null}
      {items.length === 0 ? <EmptyState icon="📦" title="No bundles" /> : (
        <Card>
          {items.map((b) => (
            <div key={b.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <span className="flex-1 text-[var(--text-sm)]">v{b.version}</span>
              <Badge tone={b.active ? "success" : "neutral"}>{b.active ? "active" : "inactive"}</Badge>
              <Button size="sm" variant="ghost" loading={busyId === b.id} disabled={busyId !== null} onClick={() => void toggle(b.id, b.active)}>{b.active ? "Deactivate" : "Activate"}</Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

export function AuditPage() {
  const [items, setItems] = useState<Array<{ id: string; adminId: string; action: string; createdAt: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminApi<{ entries: Array<{ id: string; adminId: string; action: string; createdAt: string }> }>("/v1/admin/audit-log?limit=100")
      .then((r) => setItems(r.entries ?? [])).catch((e) => setError(e instanceof Error ? e.message : "Could not load audit log"));
  }, []);
  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Audit log (hash-chained)</SectionTitle>
      {items.length === 0 ? <EmptyState icon="📜" title="No entries" /> : (
        <Card>
          {items.map((a) => (
            <div key={a.id} className="border-b border-[var(--border)] p-3 last:border-0">
              <p className="text-[var(--text-sm)]">{a.action}</p>
              <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{a.adminId} · {a.createdAt}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

export function SupportTicketsPage() {
  type Ticket = { id: string; userId: string; subject: string; category: string; priority: string; status: string; assignedAdminId: string | null; createdAt: string; updatedAt: string; resolvedAt: string | null };
  type TicketMessage = { id: string; ticketId: string; authorType: string; authorId: string; body: string; createdAt: string };
  type TicketDetail = { ticket: Ticket; messages: TicketMessage[] };

  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [resolutionNote, setResolutionNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      adminApi<{ tickets: Ticket[] }>("/v1/admin/support/tickets")
        .then((r) => { setTickets(r.tickets); setError(null); })
        .catch((e) => setError(e instanceof Error ? e.message : "Could not load tickets")),
    [],
  );

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedId) { setDetail(null); return; }
    adminApi<TicketDetail>(`/v1/admin/support/tickets/${encodeURIComponent(selectedId)}`)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not load ticket"); });
    return () => { cancelled = true; };
  }, [selectedId]);

  const reloadDetail = async (id: string) => {
    try { setDetail(await adminApi<TicketDetail>(`/v1/admin/support/tickets/${encodeURIComponent(id)}`)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load ticket"); }
  };

  const sendReply = async () => {
    if (!selectedId || !replyBody.trim()) return;
    setBusy(true);
    try {
      await adminApi(`/v1/admin/support/tickets/${encodeURIComponent(selectedId)}/reply`, { method: "POST", body: { body: replyBody.trim() } });
      setReplyBody("");
      await load();
      await reloadDetail(selectedId);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not send reply"); }
    finally { setBusy(false); }
  };

  const escalate = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await adminApi(`/v1/admin/support/tickets/${encodeURIComponent(selectedId)}/escalate`, { method: "POST", body: {} });
      await load();
      await reloadDetail(selectedId);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not escalate"); }
    finally { setBusy(false); }
  };

  const resolve = async () => {
    if (!selectedId) return;
    if (!resolutionNote.trim()) { setError("A resolution note is required to resolve a ticket."); return; }
    setBusy(true);
    try {
      await adminApi(`/v1/admin/support/tickets/${encodeURIComponent(selectedId)}/status`, { method: "PATCH", body: { status: "resolved", resolutionNote: resolutionNote.trim() } });
      setResolutionNote("");
      await load();
      await reloadDetail(selectedId);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not resolve ticket"); }
    finally { setBusy(false); }
  };

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!tickets) return <div className="flex flex-col gap-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>;

  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Support tickets</SectionTitle>
      {tickets.length === 0 ? <EmptyState icon="🎧" title="No tickets" message="The agent queue is currently empty." /> : (
        <Card>
          {tickets.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSelectedId(t.id)}
              className="flex w-full flex-col gap-1 border-b border-[var(--border)] p-3 text-left last:border-0 hover:bg-[var(--surface-2)]"
            >
              <span className="flex items-center gap-2">
                <span className="text-[var(--text-sm)] font-semibold">{t.subject}</span>
                <Badge tone={t.status === "open" ? "live" : t.status === "resolved" ? "success" : "warning"}>{t.status}</Badge>
              </span>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{t.userId} · {t.category} · priority {t.priority}</span>
            </button>
          ))}
        </Card>
      )}

      {selectedId ? (
        detail ? (
          <Card className="p-4">
            <SectionTitle
              action={<Badge tone="info">{detail.ticket.status}</Badge>}
            >
              Ticket {detail.ticket.id.slice(0, 8)}
            </SectionTitle>
            <p className="text-[var(--text-sm)] font-semibold">{detail.ticket.subject}</p>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">User {detail.ticket.userId} · {detail.ticket.category} · priority {detail.ticket.priority}</p>
            <div className="mt-3 flex flex-col gap-2">
              {detail.messages.map((m) => (
                <div key={m.id} className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3">
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{m.authorType} · {m.authorId} · {m.createdAt}</p>
                  <p className="text-[var(--text-sm)]">{m.body}</p>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-col gap-2">
              <Input label="Agent reply" value={replyBody} onChange={(e) => setReplyBody(e.target.value)} placeholder="Reply to the player" />
              <div className="flex gap-2">
                <Button onClick={() => void sendReply()} loading={busy} disabled={!replyBody.trim()}>Send reply</Button>
                <Button variant="ghost" onClick={() => void escalate()} disabled={busy}>Escalate</Button>
                <Button variant="danger" onClick={() => void resolve()} disabled={busy}>Resolve</Button>
              </div>
              <Input label="Resolution note" value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} placeholder="Required to resolve" />
            </div>
          </Card>
        ) : (
          <Skeleton className="h-40" />
        )
      ) : (
        <EmptyState icon="🎫" title="Select a ticket" message="Pick a ticket from the queue to read the thread and act on it." />
      )}
    </div>
  );
}

export function AdminLogin() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const sessionReason = (location.state as { reason?: string } | null)?.reason;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(sessionReason ?? null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid min-h-screen place-items-center bg-[var(--bg)] p-4">
      <Card className="w-full max-w-sm p-4">
        <h1 className="mb-3 text-[var(--text-lg)] font-bold">Admin login</h1>
        <div className="flex flex-col gap-3">
          <Input label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Input label="6-digit TOTP" value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} hint="From your authenticator app" />
          {error ? <p role="alert" className="text-[var(--text-sm)] text-[var(--danger)]">{error}</p> : null}
          <Button fullWidth loading={busy} disabled={!email || !password || totp.length !== 6} onClick={async () => {
            setBusy(true);
            try {
              const r = await adminApi<AdminLoginResponse>("/v1/admin/auth/login", { method: "POST", body: { email, password, totp } });
              setAdminToken(r.token);
              dispatch(login({ token: r.token, admin: r.admin, expiresInMs: r.expiresInMs }));
              navigate("/", { replace: true });
            } catch (e) { setError(e instanceof Error ? e.message : "Login failed"); }
            finally { setBusy(false); }
          }}>
            Sign in
          </Button>
        </div>
      </Card>
    </div>
  );
}
