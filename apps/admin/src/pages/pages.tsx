import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useSelector, useDispatch } from "react-redux";
import { Badge, BrandBadge, BrandDivider, BrandLogo, Button, Card, Stat, Skeleton, ErrorState, EmptyState, ConfirmDialog, Input, ProgressBar, Select, Icon, IconButton, SearchInput, useEscape, useFocusTrap, useScrollLock } from "@gp/ui";
import {
  LogOut,
  LayoutDashboard,
  Activity,
  BarChart3,
  ArrowDownToLine,
  ShieldAlert,
  Users,
  Headset,
  SlidersHorizontal,
  Package,
  ScrollText,
  AlertTriangle,
  Search,
  Radio,
  Clock,
  Fingerprint,
  Send,
  ShieldCheck,
  LockKeyhole,
  Database,
  Server,
  CircleCheck,
  RefreshCw,
  Sparkles,
  Target,
  TrendingDown,
  Landmark,
  UserRound,
  Ticket,
} from "lucide-react";
import { adminApi, can, consumeAdminUnauthorizedNotice, setAdminToken, stepUpTotp, ADMIN_PAGES } from "../api.js";
import type { AdminRootState } from "../admin-store.js";
import { login, logout } from "../admin-store.js";
import type { AdminRole } from "../admin-store.js";

type PageDef = { path: string; label: string; roles: AdminRole[]; icon: typeof LayoutDashboard; group: string };

// Navigation and route guards must read the SAME matrix. A second hand-written
// list here used to let a finance admin open /config by typing the URL even
// though the link was hidden.
const PAGE_ICONS: Record<string, PageDef["icon"]> = {
  "/": LayoutDashboard,
  "/exposure": Activity,
  "/withdrawals": ArrowDownToLine,
  "/risk": ShieldAlert,
  "/users": Users,
  "/support": Headset,
  "/config": SlidersHorizontal,
  "/bundles": Package,
  "/audit": ScrollText,
  "/personalization-analytics": BarChart3,
};
const PAGE_GROUPS: Record<string, string> = {
  "/": "Monitor",
  "/exposure": "Monitor",
  "/withdrawals": "Operations",
  "/risk": "Operations",
  "/users": "Operations",
  "/support": "Operations",
  "/config": "Platform",
  "/bundles": "Platform",
  "/audit": "Platform",
  "/personalization-analytics": "Platform",
};
const PAGES: PageDef[] = ADMIN_PAGES.map((p) => ({
  ...p,
  roles: [...p.roles],
  icon: PAGE_ICONS[p.path] ?? LayoutDashboard,
  group: PAGE_GROUPS[p.path] ?? "Platform",
}));

/** One pending/error state per privileged action: prevents double submits. */
function useAdminAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The action was refused");
    } finally {
      setBusy(false);
    }
  };
  const reset = () => { setError(null); setBusy(false); };
  return { busy, error, run, reset };
}

const ENV = import.meta.env.VITE_ENV ?? "STAGING";

/* -------------------------------------------------------------------------- */
/* Shared presentation                                                         */
/* -------------------------------------------------------------------------- */

function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <p className="mb-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand" /> {eyebrow}
        </p>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--text)] sm:text-[var(--text-3xl)]">
          {title}
        </h1>
        {description ? <p className="mt-1 max-w-2xl text-[var(--text-sm)] text-[var(--text-muted)]">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}

function IconTile({ icon: Icon, tint = "var(--primary)" }: { icon: typeof LayoutDashboard; tint?: string }) {
  return (
    <span
      aria-hidden
      className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[var(--hairline)]"
      style={{ color: tint, background: `color-mix(in srgb, ${tint} 14%, transparent)` }}
    >
      <Icon size={18} strokeWidth={2} />
    </span>
  );
}

function ListRow({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-[var(--hairline)] p-3 transition-colors last:border-0 hover:bg-[color-mix(in_srgb,var(--text)_3%,transparent)]">
      {children}
    </div>
  );
}

const fmt = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

/* -------------------------------------------------------------------------- */
/* Shell                                                                       */
/* -------------------------------------------------------------------------- */

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { role, adminId } = useSelector((s: AdminRootState) => s.admin);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileNavRef = useRef<HTMLElement>(null);
  useEscape(() => setMobileOpen(false), mobileOpen);
  useScrollLock(mobileOpen);
  useFocusTrap(mobileNavRef, mobileOpen);
  if (!role) return null;

  const groups = Array.from(new Set(PAGES.filter((p) => can(p.roles, role)).map((p) => p.group)));

  const nav = (onNavigate?: () => void) => (
    <>
      {groups.map((group) => (
        <div key={group} className="mb-4">
          <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-[color-mix(in_srgb,var(--text-muted)_70%,transparent)]">
            {group}
          </p>
          <nav aria-label={group} className="flex flex-col gap-0.5">
            {PAGES.filter((p) => p.group === group && can(p.roles, role)).map((p) => {
              const active = location.pathname === p.path;
              return (
                <button
                  key={p.path}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    navigate(p.path);
                    onNavigate?.();
                  }}
                  className={[
                    "group relative flex min-h-11 items-center gap-3 rounded-[var(--radius-input)] px-3 text-left text-[var(--text-sm)] font-semibold transition-all duration-press",
                    active
                      ? "motion-nav-active bg-[color-mix(in_srgb,var(--primary)_18%,transparent)] text-[var(--text)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_30%,transparent)]"
                      : "text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] hover:text-[var(--text)]",
                  ].join(" ")}
                >
                  {active ? <span aria-hidden className="absolute left-0 top-2 h-7 w-1 rounded-r-full bg-brand" /> : null}
                  <p.icon size={17} className={active ? "text-[var(--primary)]" : "text-[var(--text-muted)] group-hover:text-[var(--text)]"} />
                  <span className="flex-1">{p.label}</span>
                  {active ? <Icon name="chevron-right" size={14} className="text-[var(--primary)]" /> : null}
                </button>
              );
            })}
          </nav>
        </div>
      ))}
    </>
  );

  const logoutButton = (
    <Button
      variant="ghost"
      fullWidth
      onClick={async () => {
        try {
          await adminApi("/v1/admin/auth/logout", { method: "POST" });
        } catch {
          // clear local state even if the gateway is unreachable; the 15-minute
          // token expiry is the backstop
        }
        setAdminToken(null);
        dispatch(logout());
        navigate("/login");
      }}
    >
      <LogOut size={16} /> Logout
    </Button>
  );

  return (
    <div className="relative flex min-h-screen bg-transparent">
      <div className="app-atmosphere" aria-hidden>
        <span className="aurora-orb left-[15%] top-[10%] h-72 w-72 bg-[var(--primary)]" />
        <span className="aurora-orb bottom-[5%] right-[10%] h-80 w-80 bg-[var(--accent-2)]" />
      </div>

      {/* desktop sidebar */}
      <aside className="glass sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r lg:flex">
        <div className="border-b border-[var(--hairline)] p-4">
          <div className="flex items-center gap-2.5">
            <BrandLogo variant="horizontal" height={30} tone="auto" decorative />
          </div>
          <p className="mt-2 text-[9px] font-bold uppercase tracking-[var(--tracking-label)] text-[var(--brand-cyan)]">
            Command · Aviator
          </p>
          <div className="mt-3 flex items-center gap-2">
            <BrandBadge accent={ENV === "PRODUCTION" ? "pink" : "gold"}>{ENV}</BrandBadge>
            <BrandBadge accent="cyan">Online</BrandBadge>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">{nav()}</div>
        <div className="safe-bottom border-t border-[var(--hairline)] p-3">
          <div className="mb-2 flex items-center gap-2 rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2">
            <span aria-hidden className="grid h-8 w-8 place-items-center rounded-lg bg-[var(--grad-brand)] text-[var(--text-xs)] font-extrabold text-white">
              {adminId ? adminId.slice(0, 2).toUpperCase() : "AD"}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[var(--text-xs)] font-bold">{adminId ?? "Admin"}</p>
              <p className="truncate text-[10px] uppercase tracking-wide text-[var(--text-muted)]">{role}</p>
            </div>
          </div>
          {logoutButton}
        </div>
      </aside>

      {/* mobile top bar */}
      <div className="glass sticky top-0 z-30 flex h-14 w-full items-center gap-2 border-b px-3 lg:hidden">
        <IconButton label="Open navigation" icon="menu" variant="outlined" onClick={() => setMobileOpen(true)} />
        <BrandLogo variant="horizontal" height={26} tone="auto" decorative />
        <span className="flex-1" />
        <BrandBadge accent={ENV === "PRODUCTION" ? "pink" : "gold"}>{ENV}</BrandBadge>
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="ds-backdrop ds-focusable animate-fade-in"
          />
          <aside
            ref={mobileNavRef}
            role="dialog"
            aria-modal="true"
            aria-label="Admin navigation"
            className="motion-drawer glass absolute inset-y-0 left-0 flex w-[86%] max-w-xs flex-col border-r shadow-lg"
          >
            <div className="border-b border-[var(--hairline)] p-4">
              <div className="flex items-center justify-between">
                <BrandLogo variant="horizontal" height={28} tone="auto" decorative />
                <IconButton label="Close navigation" icon="close" variant="ghost" onClick={() => setMobileOpen(false)} />
              </div>
              <div className="mt-3"><BrandDivider label="Command" /></div>
            </div>
            <div className="flex-1 overflow-y-auto p-3">{nav(() => setMobileOpen(false))}</div>
            <div className="border-t border-[var(--hairline)] p-3">{logoutButton}</div>
          </aside>
        </div>
      ) : null}

      <main className="relative z-10 min-w-0 flex-1 p-3 sm:p-5 lg:p-7">
        <div className="mx-auto w-full max-w-6xl">
          {ENV === "PRODUCTION" ? (
            <div className="mb-5 flex items-center gap-2 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] px-3 py-2 text-[var(--text-sm)] font-bold text-[var(--danger)]">
              <AlertTriangle size={16} /> Production environment — every change is written to the audit log.
            </div>
          ) : null}
          {/* CSS-only page choreography: admin has no Framer Motion dependency.
              The key remounts the surface on route change; reduced motion is
              handled by the shared stylesheet. */}
          <div key={location.pathname} className="motion-enter">
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Pages                                                                       */
/* -------------------------------------------------------------------------- */

export function OverviewPage() {
  const [data, setData] = useState<Record<string, string | number | null> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    adminApi<Record<string, string | number | null>>("/v1/admin/dashboard")
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load dashboard"));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <div className="flex flex-col gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>;
  const stats: Array<[string, string | number | null, string, typeof LayoutDashboard]> = [
    ["Online users", data.activeUsers ?? null, "var(--info)", Users],
    ["Live bets", data.liveBets ?? null, "var(--primary)", Activity],
    ["Staked this round", data.stakedThisRound ?? null, "var(--warning)", Database],
    ["Deposits today", data.depositsToday ?? null, "var(--success)", ArrowDownToLine],
    ["Withdrawals today", data.withdrawalsToday ?? null, "var(--accent)", Server],
    ["Pending withdrawals", data.pendingWithdrawals ?? null, "var(--warning)", Clock],
    ["Open risk flags", data.openRiskFlags ?? null, "var(--danger)", ShieldAlert],
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Command centre"
        title="Overview"
        description="A live snapshot of the platform. Refresh any time — no cached figures."
        actions={<Button variant="ghost" size="sm" onClick={() => void load()}><RefreshCw size={15} /> Refresh</Button>}
      />
      <div className="glass flex items-center gap-3 rounded-[var(--radius-lg)] px-4 py-3">
        <IconTile icon={Radio} tint="var(--success)" />
        <div className="flex-1">
          <p className="font-display text-[var(--text-sm)] font-bold">Platform online</p>
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">All worker services reporting. Watch the risk queue and withdrawals below.</p>
        </div>
        <Badge tone="success" pulse>LIVE</Badge>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        {stats.map(([label, v, tint, Icon]) => (
          <Card key={label} className="p-3">
            <div className="flex items-start justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">{label}</span>
              <span aria-hidden className="grid h-8 w-8 place-items-center rounded-lg" style={{ color: tint, background: `color-mix(in srgb, ${tint} 15%, transparent)` }}>
                <Icon size={16} />
              </span>
            </div>
            <p className="mt-2 truncate font-display text-[var(--text-xl)] font-extrabold tabular-nums">{v ?? "—"}</p>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function ExposurePage() {
  const [data, setData] = useState<{ roundId: string; liability: string; maxLiability: string; activeBets: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    return adminApi<{ roundId: string; liability: string; maxLiability: string; activeBets: number }>("/v1/admin/exposure")
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load exposure"));
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Skeleton className="h-40" />;
  const pct = Number(data.maxLiability) > 0 ? (Number(data.liability) / Number(data.maxLiability)) * 100 : 0;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Risk desk"
        title="Live exposure"
        description="Current round liability against the configured ceiling. Refreshes every 5s."
        actions={<Badge tone="live" pulse>AUTO-REFRESH</Badge>}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat icon={<Target size={14} />} label="Round" value={<span className="font-mono text-[var(--text-base)]">{data.roundId}</span>} />
        <Stat icon={<TrendingDown size={14} />} label="Liability now" value={<span className="tabular-nums">{data.liability}</span>} />
        <Stat icon="🛡️" label="Max liability" value={<span className="tabular-nums">{data.maxLiability}</span>} />
      </div>
      <Card className="p-5">
        <div className="mb-2 flex items-center justify-between text-[var(--text-sm)] font-bold">
          <span>Liability utilisation</span>
          <span className={pct > 85 ? "text-[var(--danger)]" : "text-[var(--success)]"}>{pct.toFixed(1)}%</span>
        </div>
        <ProgressBar percent={pct} label="Liability utilisation" />
        <p className="mt-3 text-[var(--text-sm)] text-[var(--text-muted)]">Active bets: <span className="font-bold text-[var(--text)] tabular-nums">{data.activeBets}</span></p>
      </Card>
    </div>
  );
}

type WithdrawalRow = { id: string; userId: string; amount: string; method: string; status: string };

const WITHDRAWAL_QUEUE_OPTIONS = [
  { value: "pending", label: "Review queue" },
  { value: "needs_reconciliation", label: "Needs reconciliation" },
] as const;

export function WithdrawalsPage() {
  const [items, setItems] = useState<WithdrawalRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; approve: boolean } | null>(null);
  const [queue, setQueue] = useState<string>("pending");
  const decision = useAdminAction();
  const isReconciliation = queue === "needs_reconciliation";

  const load = useCallback((status: string) => {
    setError(null);
    return adminApi<{ items: WithdrawalRow[] }>(`/v1/admin/withdrawals?status=${encodeURIComponent(status)}`)
      .then((r) => setItems(r.items))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load withdrawals"));
  }, []);
  const reload = useCallback(() => load(queue), [load, queue]);
  useEffect(() => { void reload(); }, [reload]);

  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Finance"
        title="Withdrawals"
        description={isReconciliation
          ? "Debits reversed after approval could not be committed. Reconcile these against the provider; they cannot be approved again."
          : "Review pending payouts. Every decision is written to the hash-chained audit log."}
        actions={<Badge tone={isReconciliation ? "danger" : items.length ? "warning" : "success"}>{items.length} {isReconciliation ? "to reconcile" : "pending"}</Badge>}
      />
      <div className="w-64">
        <Select
          label="Queue"
          value={queue}
          onChange={setQueue}
          options={WITHDRAWAL_QUEUE_OPTIONS.map((o) => ({ ...o }))}
          hint={isReconciliation ? "Terminal rows; no approval action applies." : "Both dual-control gates."}
        />
      </div>
      {items.length === 0 ? (
        <EmptyState
          icon={<Landmark size={26} />}
          title="Queue clear"
          message={isReconciliation ? "No withdrawals need reconciliation." : "No withdrawals are waiting for review."}
        />
      ) : (
        <Card>
          {items.map((w) => (
            <ListRow key={w.id}>
              <IconTile icon={isReconciliation ? AlertTriangle : ArrowDownToLine} tint={isReconciliation ? "var(--danger)" : "var(--warning)"} />
              <div className="min-w-[140px] flex-1">
                <p className="font-display text-[var(--text-sm)] font-bold">{w.amount}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{w.method} · {w.id}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{w.userId}</p>
              </div>
              <Badge tone={isReconciliation ? "danger" : "neutral"}>
                {isReconciliation ? "Reconciliation" : w.status === "awaiting_second_approval" ? "Second approval" : "Review"}
              </Badge>
              {isReconciliation ? null : (
                <>
                  <Button size="sm" onClick={() => setPending({ id: w.id, approve: true })}>Approve</Button>
                  <Button size="sm" variant="danger" onClick={() => setPending({ id: w.id, approve: false })}>Reject</Button>
                </>
              )}
            </ListRow>
          ))}
        </Card>
      )}
      <ConfirmDialog
        open={!!pending}
        onClose={() => { setPending(null); decision.reset(); }}
        title={pending?.approve ? "Approve withdrawal" : "Reject withdrawal"}
        body="This action is written to the hash-chained audit log."
        confirmLabel={pending?.approve ? "Approve" : "Reject"}
        loading={decision.busy}
        error={decision.error}
        onConfirm={() => void decision.run(async () => {
          if (!pending) return;
          await adminApi(`/v1/admin/withdrawals/${pending.id}/${pending.approve ? "approve" : "reject"}`, {
            method: "POST",
            headers: { "x-totp": await stepUpTotp() },
          });
          setPending(null);
          void load(queue);
        })}
      />
    </div>
  );
}

export function RiskFlagsPage() {
  const [items, setItems] = useState<Array<{ id: string; userId: string; type: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<string | null>(null);
  const decision = useAdminAction();
  const load = () => {
    setError(null);
    return adminApi<{ items: Array<{ id: string; userId: string; type: string; status: string }> }>("/v1/admin/risk/flags")
      .then((r) => setItems(r.items))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load flags"));
  };
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Risk desk"
        title="Risk flags"
        description="Review automated and manual flags before acting on an account."
        actions={<Badge tone={items.length ? "warning" : "success"}>{items.length} open</Badge>}
      />
      {items.length === 0 ? (
        <EmptyState icon={<ShieldCheck size={26} />} title="No open flags" message="The risk queue is clear." />
      ) : (
        <Card>
          {items.map((f) => (
            <ListRow key={f.id}>
              <IconTile icon={ShieldAlert} tint="var(--danger)" />
              <div className="min-w-[140px] flex-1">
                <p className="font-display text-[var(--text-sm)] font-bold">{f.type}</p>
                <p className="font-mono text-[var(--text-xs)] text-[var(--text-muted)]">{f.userId} · {f.status}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setReview(f.id)}>Mark reviewed</Button>
            </ListRow>
          ))}
        </Card>
      )}
      <ConfirmDialog
        open={!!review}
        onClose={() => { setReview(null); decision.reset(); }}
        title="Mark flag reviewed"
        body="This records your decision against the flag in the audit log."
        confirmLabel="Mark reviewed"
        loading={decision.busy}
        error={decision.error}
        onConfirm={() => void decision.run(async () => {
          if (!review) return;
          await adminApi(`/v1/admin/risk/flags/${review}`, { method: "PATCH", body: { status: "reviewed" } });
          setReview(null);
          load();
        })}
      />
    </div>
  );
}

type AttestationView = {
  ageStatus: string;
  ageBand: string | null;
  kycStatus: string;
  kycReference: string | null;
  updatedAt: string;
};

export function UsersPage() {
  const [q, setQ] = useState("");
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<"suspend" | "activate" | "logout" | null>(null);
  const [attestation, setAttestation] = useState<AttestationView | null>(null);
  const [attestationAvailable, setAttestationAvailable] = useState(false);
  const [ageAction, setAgeAction] = useState<"verified" | "rejected" | null>(null);
  const [kycReference, setKycReference] = useState("");
  const decision = useAdminAction();
  const ageDecision = useAdminAction();
  const search = async () => {
    if (!q.trim()) return;
    setError(null);
    try {
      const r = await adminApi<Record<string, unknown>>(`/v1/admin/users/${q.trim()}`);
      setDetail(r);
      setError(null);
      // The attestation read is separate: a responsible-gaming outage must not
      // hide the account itself, so a failure only disables the age panel.
      try {
        const att = await adminApi<{ attestation: AttestationView | null }>(`/v1/admin/users/${q.trim()}/attestation`);
        setAttestation(att.attestation);
        setAttestationAvailable(true);
      } catch {
        setAttestation(null);
        setAttestationAvailable(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load user");
    }
  };
  const fields = detail ? Object.entries(detail).slice(0, 8) : [];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Operations"
        title="Users"
        description="Look up an account by ID. Account changes are step-up protected and audited."
      />
      <Card className="flex flex-wrap gap-2 p-3">
        <div className="min-w-[220px] flex-1">
          <SearchInput
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void search(); }}
            onClear={() => setQ("")}
            placeholder="User ID"
            aria-label="User ID"
          />
        </div>
        <Button onClick={() => void search()}><Search size={16} /> Search</Button>
      </Card>
      {error ? <ErrorState message={error} onRetry={() => void search()} /> : null}
      {detail ? (
        <Card className="p-5">
          <div className="mb-4 flex items-center gap-3">
            <IconTile icon={Users} tint="var(--info)" />
            <div>
              <h2 className="font-display text-[var(--text-lg)] font-bold">{fmt(detail.username ?? detail.email ?? q)}</h2>
              <p className="font-mono text-[var(--text-xs)] text-[var(--text-muted)]">{q}</p>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {fields.map(([key, value]) => (
              <div key={key} className="rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{key}</p>
                <p className="mt-1 truncate font-mono text-[var(--text-sm)] text-[var(--text)]" title={fmt(value)}>{fmt(value)}</p>
              </div>
            ))}
          </div>
          <details className="mt-3 rounded-[var(--radius-input)] border border-[var(--hairline)] p-3">
            <summary className="cursor-pointer text-[var(--text-xs)] font-bold text-[var(--text-muted)]">Raw record</summary>
            <pre className="mt-2 max-h-72 overflow-auto text-[var(--text-xs)]">{JSON.stringify(detail, null, 2)}</pre>
          </details>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--hairline)] pt-4">
            <Button size="sm" variant="danger" onClick={() => setAction("suspend")}>Suspend</Button>
            <Button size="sm" onClick={() => setAction("activate")}>Activate</Button>
            <Button size="sm" variant="ghost" onClick={() => setAction("logout")}><LogOut size={15} /> Force logout</Button>
          </div>
          <div className="mt-4 border-t border-[var(--hairline)] pt-4">
            <div className="mb-2 flex items-center gap-3">
              <IconTile icon={Fingerprint} tint="var(--warning)" />
              <div>
                <h3 className="font-display text-[var(--text-sm)] font-bold">Age / KYC attestation</h3>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                  Records the outcome of a check performed elsewhere. Play and money movement stay refused until the age status is verified.
                </p>
              </div>
            </div>
            {!attestationAvailable ? (
              <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Attestation service unavailable; the account itself is unaffected.</p>
            ) : attestation ? (
              <div className="grid gap-2 sm:grid-cols-3">
                {([["Age status", attestation.ageStatus], ["KYC status", attestation.kycStatus], ["KYC reference", attestation.kycReference ?? "none"]] as const).map(([label, value]) => (
                  <div key={label} className="rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{label}</p>
                    <p className="mt-1 truncate font-mono text-[var(--text-sm)]">{value}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[var(--text-xs)] text-[var(--text-muted)]">No attestation recorded for this account.</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="min-w-[220px] flex-1">
                <Input
                  value={kycReference}
                  onChange={(e) => setKycReference(e.target.value)}
                  placeholder="KYC reference (optional, e.g. vendor case id)"
                  aria-label="KYC reference"
                />
              </div>
              <Button size="sm" onClick={() => setAgeAction("verified")}><ShieldCheck size={15} /> Mark verified</Button>
              <Button size="sm" variant="danger" onClick={() => setAgeAction("rejected")}>Reject</Button>
            </div>
          </div>
        </Card>
      ) : (
        <EmptyState icon={<UserRound size={26} />} title="Search by user ID" message="Account details, devices, bets and payments appear here." />
      )}
      <ConfirmDialog
        open={!!action}
        onClose={() => { setAction(null); decision.reset(); }}
        title={action === "suspend" ? "Suspend account" : action === "activate" ? "Activate account" : "Log out all devices"}
        body="This is a sensitive account change and is written to the hash-chained audit log."
        confirmLabel={action === "logout" ? "Log out" : action === "suspend" ? "Suspend" : "Activate"}
        loading={decision.busy}
        error={decision.error}
        onConfirm={() => void decision.run(async () => {
          if (!action || !q.trim()) return;
          const path = action === "logout" ? "logout-all" : "status";
          await adminApi(`/v1/admin/users/${q.trim()}/${path}`, {
            method: action === "logout" ? "POST" : "PATCH",
            ...(action === "logout" ? {} : { body: { status: action === "suspend" ? "suspended" : "active" } }),
            headers: { "x-totp": await stepUpTotp() },
          });
          setAction(null);
          await search();
        })}
      />
      <ConfirmDialog
        open={!!ageAction}
        onClose={() => { setAgeAction(null); ageDecision.reset(); }}
        title={ageAction === "verified" ? "Mark age verified" : "Mark age check rejected"}
        body="This controls whether the account can play or move money. It is step-up protected and written to the hash-chained audit log."
        confirmLabel={ageAction === "verified" ? "Mark verified" : "Mark rejected"}
        loading={ageDecision.busy}
        error={ageDecision.error}
        onConfirm={() => void ageDecision.run(async () => {
          if (!ageAction || !q.trim()) return;
          await adminApi(`/v1/admin/users/${q.trim()}/attestation`, {
            method: "POST",
            body: { ageStatus: ageAction, ...(kycReference.trim() ? { kycReference: kycReference.trim() } : {}) },
            headers: { "x-totp": await stepUpTotp() },
          });
          setAgeAction(null);
          await search();
        })}
      />
    </div>
  );
}

export function ConfigPage() {
  const [rows, setRows] = useState<Array<{ key: string; value: unknown }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ key: string; value: string } | null>(null);
  const decision = useAdminAction();
  const load = () => {
    setError(null);
    return adminApi<{ items: Array<{ key: string; value: unknown }> }>("/v1/admin/config")
      .then((r) => setRows(r.items))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load config"));
  };
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Platform"
        title="Platform config"
        description="Live settings shared by every service. Changes publish a config.updated event."
        actions={<Badge tone="danger"><LockKeyhole size={12} /> TOTP required</Badge>}
      />
      <Card>
        {rows.map((r) => (
          <ListRow key={r.key}>
            <IconTile icon={SlidersHorizontal} tint="var(--info)" />
            <code className="min-w-[140px] flex-1 text-[var(--text-sm)] text-[var(--text)]">{r.key}</code>
            <code className="max-w-[45%] truncate text-[var(--text-xs)] text-[var(--text-muted)]">{JSON.stringify(r.value)}</code>
            <Button size="sm" variant="ghost" onClick={() => setEdit({ key: r.key, value: JSON.stringify(r.value) })}>Edit</Button>
          </ListRow>
        ))}
      </Card>
      <ConfirmDialog
        open={!!edit}
        onClose={() => { setEdit(null); decision.reset(); }}
        title={`Update ${edit?.key ?? ""}`}
        body="A diff preview is shown in the audit log. This publishes config.updated."
        confirmLabel="Save"
        loading={decision.busy}
        error={decision.error}
        onConfirm={() => void decision.run(async () => {
          if (!edit) return;
          let parsed: unknown = edit.value;
          try { parsed = JSON.parse(edit.value); } catch { parsed = edit.value; }
          await adminApi(`/v1/admin/config/${edit.key}`, {
            method: "PATCH",
            body: { value: parsed },
            headers: { "x-totp": await stepUpTotp() },
          });
          setEdit(null);
          load();
        })}
      />
    </div>
  );
}

export function BundlesPage() {
  const [items, setItems] = useState<Array<{ id: number; version: string; active: boolean }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toggle, setToggle] = useState<{ id: number; active: boolean } | null>(null);
  const decision = useAdminAction();
  const load = () => {
    setError(null);
    return adminApi<{ items: Array<{ id: number; version: string; active: boolean }> }>("/v1/admin/bundles")
      .then((r) => setItems(r.items))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load bundles"));
  };
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Platform"
        title="OTA bundles"
        description="Client bundles delivered to installed apps. Only one bundle should be active."
        actions={<Badge tone="info">{items.length} versions</Badge>}
      />
      {items.length === 0 ? (
        <EmptyState icon={<Package size={26} />} title="No bundles" message="Upload a client bundle to begin over-the-air updates." />
      ) : (
        <Card>
          {items.map((b) => (
            <ListRow key={b.id}>
              <IconTile icon={Package} tint={b.active ? "var(--success)" : "var(--text-muted)"} />
              <span className="min-w-[100px] flex-1 font-display text-[var(--text-base)] font-bold">v{b.version}</span>
              <Badge tone={b.active ? "success" : "neutral"}>{b.active ? "active" : "inactive"}</Badge>
              <Button size="sm" variant="ghost" onClick={() => setToggle({ id: b.id, active: b.active })}>
                {b.active ? "Deactivate" : "Activate"}
              </Button>
            </ListRow>
          ))}
        </Card>
      )}
      <ConfirmDialog
        open={!!toggle}
        onClose={() => { setToggle(null); decision.reset(); }}
        title={toggle?.active ? "Deactivate bundle" : "Activate bundle"}
        body="Changing the active bundle affects every client on its next check-in."
        confirmLabel={toggle?.active ? "Deactivate" : "Activate"}
        loading={decision.busy}
        error={decision.error}
        onConfirm={() => void decision.run(async () => {
          if (!toggle) return;
          await adminApi(`/v1/admin/bundles/${toggle.id}`, {
            method: "PATCH",
            body: { active: !toggle.active },
            headers: { "x-totp": await stepUpTotp() },
          });
          setToggle(null);
          load();
        })}
      />
    </div>
  );
}

export function AuditPage() {
  const [items, setItems] = useState<Array<{ id: string; adminId: string; action: string; createdAt: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    // admin-risk answers `{ entries }`; reading `{ items }` left the audit
    // viewer permanently empty even when the chain had records.
    adminApi<{ entries: Array<{ id: string; adminId: string; action: string; createdAt: string }> }>("/v1/admin/audit-log?limit=100")
      .then((r) => setItems(r.entries ?? [])).catch((e) => setError(e instanceof Error ? e.message : "Could not load audit log"));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Governance"
        title="Audit log"
        description="Hash-chained record of every privileged action. Newest first."
        actions={<Button variant="ghost" size="sm" onClick={() => void load()}><RefreshCw size={15} /> Refresh</Button>}
      />
      {items.length === 0 ? (
        <EmptyState icon={<ScrollText size={26} />} title="No entries" message="Privileged actions will appear here." />
      ) : (
        <Card>
          {items.map((a) => (
            <ListRow key={a.id}>
              <IconTile icon={Fingerprint} tint="var(--info)" />
              <div className="min-w-[140px] flex-1">
                <p className="font-display text-[var(--text-sm)] font-bold">{a.action}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{a.adminId}</p>
              </div>
              <span className="flex items-center gap-1.5 text-[var(--text-xs)] text-[var(--text-muted)]">
                <Clock size={13} /> {a.createdAt}
              </span>
              <Badge tone="success"><CircleCheck size={12} /> chained</Badge>
            </ListRow>
          ))}
        </Card>
      )}
    </div>
  );
}

type Analytics = {
  windowDays: number;
  profileCount: number;
  personalizationEnabled: number;
  recommendationsEnabled: number;
  eventsByType: Record<string, number>;
  favoriteCategoryCounts: Record<string, number>;
  dashboardWidgetCounts: Record<string, number>;
};

function CountBars({ title, counts, empty }: { title: string; counts: Record<string, number>; empty: string }) {
  const rows = Object.entries(counts)
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const max = rows.reduce((largest, [, value]) => Math.max(largest, value), 0);
  return (
    <Card className="p-4">
      <p className="mb-3 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">{title}</p>
      {rows.length === 0 ? (
        <EmptyState icon={<BarChart3 size={26} />} title="No records" message={empty} />
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map(([label, value]) => (
            <div key={label}>
              <div className="mb-1 flex items-center justify-between gap-3 text-[var(--text-xs)]">
                <span className="truncate font-semibold text-[var(--text)]">{label}</span>
                <span className="tabular-nums text-[var(--text-muted)]">{value}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-brand"
                  style={{ width: `${max > 0 ? Math.round((value / max) * 100) : 0}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/**
 * Superadmin-only view of real aggregate rows in the personalization schema.
 * Every number comes from `GET /v1/admin/personalization/analytics`; a failed
 * or unavailable service is shown as an error, never replaced with a sample.
 */
export function PersonalizationAnalyticsPage() {
  const [days, setDays] = useState(30);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    adminApi<{ analytics: Analytics; source: string; kind: string }>(
      `/v1/admin/personalization/analytics?days=${days}`,
    )
      .then((result) => {
        if (result.source !== "live-backend" || result.kind !== "aggregated") {
          throw new Error("The backend did not return aggregate data");
        }
        setAnalytics(result.analytics);
        setLoading(false);
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : "Could not load analytics");
        setLoading(false);
      });
  }, [days]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Intelligence · superadmin"
        title="Personalization analytics"
        description="Aggregate opt-in counts and allowlisted event counts from live backend data. No user-level rows, no inferred traits and no sample values."
        actions={
          <div className="flex items-center gap-2">
            <div className="flex rounded-[var(--radius-input)] border border-[var(--hairline)] p-0.5" role="group" aria-label="Analytics window">
              {[7, 30, 90].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={days === value}
                  onClick={() => setDays(value)}
                  className={`min-h-11 rounded-[var(--radius-input)] px-3 text-[var(--text-xs)] font-bold transition-colors ${
                    days === value ? "bg-[color-mix(in_srgb,var(--primary)_20%,transparent)] text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {value}d
                </button>
              ))}
            </div>
            <Button variant="ghost" size="sm" onClick={() => void load()}><RefreshCw size={15} /> Refresh</Button>
          </div>
        }
      />

      <div className="flex items-center gap-2 text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
        <Badge tone="info"><Database size={12} /> LIVE BACKEND DATA</Badge>
        <span>Aggregated only · {days}-day window · every view is audited</span>
      </div>

      {loading && !analytics ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {analytics ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat icon={<Users size={14} />} label="Preference profiles" value={analytics.profileCount} hint={`Window: ${analytics.windowDays} days`} />
            <Stat icon={<ShieldCheck size={14} />} label="Personalization on" value={analytics.personalizationEnabled} hint="Explicit opt-in" />
            <Stat icon={<Sparkles size={14} />} label="Suggestions on" value={analytics.recommendationsEnabled} hint="Explicit opt-in" />
            <Stat icon={<Database size={14} />} label="Event types seen" value={Object.keys(analytics.eventsByType).length} hint="Allowlisted events only" />
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            <CountBars title="Events by allowlisted type" counts={analytics.eventsByType} empty="No events were recorded in this window." />
            <CountBars title="Selected game categories" counts={analytics.favoriteCategoryCounts} empty="No category selections were recorded in this window." />
            <CountBars title="Visible dashboard widgets" counts={analytics.dashboardWidgetCounts} empty="No widget selections were recorded in this window." />
          </div>
        </>
      ) : null}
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
    adminApi<TicketDetail>(`/v1/admin/support/tickets/${selectedId}`)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not load ticket"); });
    return () => { cancelled = true; };
  }, [selectedId]);

  const reloadDetail = async (id: string) => {
    try { setDetail(await adminApi<TicketDetail>(`/v1/admin/support/tickets/${id}`)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load ticket"); }
  };

  const sendReply = async () => {
    if (!selectedId || !replyBody.trim()) return;
    setBusy(true);
    try {
      await adminApi(`/v1/admin/support/tickets/${selectedId}/reply`, {
        method: "POST", body: { body: replyBody.trim() },
        headers: { "x-totp": await stepUpTotp() },
      });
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
      await adminApi(`/v1/admin/support/tickets/${selectedId}/escalate`, {
        method: "POST", body: {},
        headers: { "x-totp": await stepUpTotp() },
      });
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
      await adminApi(`/v1/admin/support/tickets/${selectedId}/status`, {
        method: "PATCH", body: { status: "resolved", resolutionNote: resolutionNote.trim() },
        headers: { "x-totp": await stepUpTotp() },
      });
      setResolutionNote("");
      await load();
      await reloadDetail(selectedId);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not resolve ticket"); }
    finally { setBusy(false); }
  };

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!tickets) return <div className="flex flex-col gap-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Player care"
        title="Support tickets"
        description="The agent queue. Select a ticket to read the thread, reply, escalate or resolve."
        actions={<Badge tone="info">{tickets.length} in queue</Badge>}
      />
      {tickets.length === 0 ? (
        <EmptyState icon={<Headset size={26} />} title="No tickets" message="The agent queue is currently empty." />
      ) : (
        <Card>
          {tickets.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSelectedId(t.id)}
              className={[
                "flex min-h-[var(--tap-min)] w-full items-center gap-3 border-b border-[var(--hairline)] p-3 text-left transition-colors last:border-0 hover:bg-[color-mix(in_srgb,var(--text)_4%,transparent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)]",
                selectedId === t.id ? "bg-[color-mix(in_srgb,var(--primary)_10%,transparent)]" : "",
              ].join(" ")}
            >
              <IconTile icon={Headset} tint={t.priority === "high" ? "var(--danger)" : "var(--info)"} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-display text-[var(--text-sm)] font-bold">{t.subject}</span>
                  <Badge tone={t.status === "open" ? "live" : t.status === "resolved" ? "success" : "warning"}>{t.status}</Badge>
                </span>
                <span className="block truncate text-[var(--text-xs)] text-[var(--text-muted)]">
                  {t.userId} · {t.category} · priority {t.priority}
                </span>
              </span>
              <Icon name="chevron-right" size={16} className="text-[var(--text-muted)]" />
            </button>
          ))}
        </Card>
      )}

      {selectedId ? (
        detail ? (
          <Card className="p-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent)]">Ticket {detail.ticket.id.slice(0, 8)}</p>
                <h2 className="font-display text-[var(--text-xl)] font-extrabold">{detail.ticket.subject}</h2>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                  User {detail.ticket.userId} · {detail.ticket.category} · priority {detail.ticket.priority}
                </p>
              </div>
              <Badge tone="info">{detail.ticket.status}</Badge>
            </div>
            <div className="max-h-80 space-y-2 overflow-y-auto rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] p-3">
              {detail.messages.length === 0 ? (
                <p className="py-6 text-center text-[var(--text-sm)] text-[var(--text-muted)]">No messages yet — start the conversation.</p>
              ) : (
                detail.messages.map((m) => {
                  const fromAdmin = /admin|agent|staff/i.test(m.authorType);
                  return (
                    <div key={m.id} className={`flex ${fromAdmin ? "justify-end" : "justify-start"}`}>
                      <div
                        className={[
                          "max-w-[85%] rounded-2xl px-3 py-2",
                          fromAdmin
                            ? "rounded-br-sm bg-[color-mix(in_srgb,var(--primary)_22%,var(--surface))] text-[var(--text)]"
                            : "rounded-bl-sm border border-[var(--hairline)] bg-[var(--surface)] text-[var(--text)]",
                        ].join(" ")}
                      >
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-[var(--text-muted)]">
                          {m.authorType} · {m.authorId} · {m.createdAt}
                        </p>
                        <p className="whitespace-pre-wrap text-[var(--text-sm)] leading-relaxed">{m.body}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <div className="mt-4 grid gap-3 border-t border-[var(--hairline)] pt-4 sm:grid-cols-2">
              <Input label="Agent reply" value={replyBody} onChange={(e) => setReplyBody(e.target.value)} placeholder="Reply to the player" />
              <Input label="Resolution note" value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} placeholder="Required to resolve" />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => void sendReply()} loading={busy} disabled={!replyBody.trim()}><Send size={15} /> Send reply</Button>
              <Button variant="ghost" onClick={() => void escalate()} disabled={busy}>Escalate</Button>
              <Button variant="danger" onClick={() => void resolve()} disabled={busy}><CircleCheck size={15} /> Resolve</Button>
            </div>
          </Card>
        ) : (
          <Skeleton className="h-40" />
        )
      ) : (
        <EmptyState icon={<Ticket size={26} />} title="Select a ticket" message="Pick a ticket from the queue to read the thread and act on it." />
      )}
    </div>
  );
}

export function AdminLogin() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sessionExpired] = useState(() => consumeAdminUnauthorizedNotice());
  const [busy, setBusy] = useState(false);
  return (
    <div className="app-atmosphere relative grid min-h-screen place-items-center p-4">
      <div className="relative z-10 w-full max-w-md animate-fade-up">
        <div className="mb-6 text-center">
          <span aria-hidden className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-brand text-white shadow-glow"><ShieldCheck size={26} /></span>
          <h1 className="font-display text-[var(--text-2xl)] font-extrabold tracking-tight">
            GP<span className="text-[var(--primary)]">ADMIN</span>
          </h1>
          <p className="mt-1 text-[var(--text-sm)] text-[var(--text-muted)]">Privileged console · step-up authentication required</p>
        </div>
        <Card className="p-5 shadow-lg sm:p-6">
          <div className="flex flex-col gap-4">
            <Input label="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            <Input label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            <Input label="6-digit TOTP" value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} hint="From your authenticator app" inputMode="numeric" />
            {sessionExpired ? (
              <p role="status" className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] p-3 text-[var(--text-sm)] font-semibold">
                Your admin session expired. Sign in again to continue.
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--danger)]">
                {error}
              </p>
            ) : null}
            <Button fullWidth size="lg" loading={busy} disabled={!email || !password || totp.length !== 6} onClick={async () => {
              setBusy(true);
              try {
                const r = await adminApi<{ token: string; adminId: string; role: AdminRole }>("/v1/admin/auth/login", { method: "POST", body: { email, password, totp } });
                setAdminToken(r.token);
                dispatch(login(r));
                navigate("/");
              } catch (e) { setError(e instanceof Error ? e.message : "Login failed"); }
              finally { setBusy(false); }
            }}>
              <Fingerprint size={18} /> Sign in
            </Button>
          </div>
        </Card>
        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
          <LockKeyhole size={12} className="text-[var(--success)]" /> Every privileged action is written to the audit log.
        </p>
      </div>
    </div>
  );
}
