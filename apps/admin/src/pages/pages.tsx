import { useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useSelector, useDispatch } from "react-redux";
import { Button, Card, SectionTitle, Stat, Skeleton, ErrorState, EmptyState, ConfirmDialog, Input, Badge } from "@gp/ui";
import { LogOut } from "lucide-react";
import { adminApi, can, setAdminToken } from "../api.js";
import type { AdminRootState } from "../admin-store.js";
import { logout } from "../admin-store.js";
import type { AdminRole } from "../admin-store.js";

const PAGES: Array<{ path: string; label: string; roles: AdminRole[] }> = [
  { path: "/", label: "Overview", roles: ["superadmin", "finance", "risk", "support"] },
  { path: "/exposure", label: "Live Exposure", roles: ["risk", "superadmin"] },
  { path: "/withdrawals", label: "Withdrawals", roles: ["finance", "superadmin"] },
  { path: "/risk", label: "Risk Flags", roles: ["risk", "superadmin"] },
  { path: "/users", label: "Users", roles: ["support", "risk", "finance", "superadmin"] },
  { path: "/config", label: "Config", roles: ["superadmin"] },
  { path: "/bundles", label: "OTA Bundles", roles: ["superadmin"] },
  { path: "/audit", label: "Audit Log", roles: ["superadmin"] },
];

const ENV = import.meta.env.VITE_ENV ?? "STAGING";

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { role, adminId } = useSelector((s: AdminRootState) => s.admin);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  if (!role) return null;
  return (
    <div className="flex min-h-screen bg-[var(--bg)]">
      <aside className="w-56 border-r border-[var(--border)] bg-[var(--surface)] p-3">
        <p className="mb-3 px-2 text-[var(--text-lg)] font-extrabold">
          GP<span style={{ color: "var(--primary)" }}>ADMIN</span>
        </p>
        <Badge tone={ENV === "PRODUCTION" ? "danger" : "warning"} className="mb-3">{ENV}</Badge>
        <nav className="flex flex-col gap-1">
          {PAGES.filter((p) => can(p.roles, role)).map((p) => (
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
        <p className="mt-4 px-2 text-[var(--text-xs)] text-[var(--text-muted)]">{adminId} · {role}</p>
        <Button
          variant="ghost"
          fullWidth
          onClick={() => { setAdminToken(null); dispatch(logout()); navigate("/login"); }}
        >
          <LogOut size={16} /> Logout
        </Button>
      </aside>
      <main className="flex-1 p-4">{children}</main>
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
    ["Live bets", data.liveBets ?? null],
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
  const [data, setData] = useState<{ roundId: string; liability: string; maxLiability: string; activeBets: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => adminApi<{ roundId: string; liability: string; maxLiability: string; activeBets: number }>("/v1/admin/exposure").then(setData).catch((e) => setError(e instanceof Error ? e.message : "Could not load exposure"));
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
        <Stat label="Round" value={data.roundId} />
        <Stat label="Liability now" value={data.liability} />
        <Stat label="Max liability" value={data.maxLiability} />
      </div>
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Active bets: {data.activeBets} — refreshes every 5s.</p>
    </div>
  );
}

export function WithdrawalsPage() {
  const [items, setItems] = useState<Array<{ id: string; userId: string; amount: string; method: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; approve: boolean } | null>(null);
  const load = () => adminApi<{ items: Array<{ id: string; userId: string; amount: string; method: string; status: string }> }>("/v1/admin/withdrawals?status=pending").then((r) => setItems(r.items)).catch((e) => setError(e instanceof Error ? e.message : "Could not load withdrawals"));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Withdrawals — pending</SectionTitle>
      {items.length === 0 ? <EmptyState icon="🏦" title="No pending withdrawals" /> : (
        <Card>
          {items.map((w) => (
            <div key={w.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <div className="flex-1"><p className="text-[var(--text-sm)]">{w.id}</p><p className="text-[var(--text-xs)] text-[var(--text-muted)]">{w.amount} · {w.method}</p></div>
              <Button size="sm" onClick={() => setPending({ id: w.id, approve: true })}>Approve</Button>
              <Button size="sm" variant="danger" onClick={() => setPending({ id: w.id, approve: false })}>Reject</Button>
            </div>
          ))}
        </Card>
      )}
      <ConfirmDialog
        open={!!pending}
        onClose={() => setPending(null)}
        title={pending?.approve ? "Approve withdrawal" : "Reject withdrawal"}
        body="This action is written to the hash-chained audit log."
        confirmLabel={pending?.approve ? "Approve" : "Reject"}
        onConfirm={async () => {
          if (!pending) return;
          await adminApi(`/v1/admin/withdrawals/${pending.id}/${pending.approve ? "approve" : "reject"}`, { method: "POST" });
          setPending(null);
          load();
        }}
      />
    </div>
  );
}

export function RiskFlagsPage() {
  const [items, setItems] = useState<Array<{ id: string; userId: string; type: string; status: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => adminApi<{ items: Array<{ id: string; userId: string; type: string; status: string }> }>("/v1/admin/risk/flags").then((r) => setItems(r.items)).catch((e) => setError(e instanceof Error ? e.message : "Could not load flags"));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Risk flags</SectionTitle>
      {items.length === 0 ? <EmptyState icon="🛡️" title="No open flags" /> : (
        <Card>
          {items.map((f) => (
            <div key={f.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <div className="flex-1"><p className="text-[var(--text-sm)]">{f.type}</p><p className="text-[var(--text-xs)] text-[var(--text-muted)]">{f.userId} · {f.status}</p></div>
              <Button size="sm" variant="ghost" onClick={async () => { await adminApi(`/v1/admin/risk/flags/${f.id}`, { method: "PATCH", body: { status: "reviewed" } }); load(); }}>Mark reviewed</Button>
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
  const search = async () => {
    if (!q.trim()) return;
    try { const r = await adminApi<Record<string, unknown>>(`/v1/admin/users/${q.trim()}`); setDetail(r); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load user"); }
  };
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Users</SectionTitle>
      <div className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="User ID" aria-label="User ID" className="h-12 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3" />
        <Button onClick={() => void search()}>Search</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => setError(null)} /> : null}
      {detail ? (
        <Card className="p-4">
          <pre className="overflow-auto text-[var(--text-xs)]">{JSON.stringify(detail, null, 2)}</pre>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="danger" onClick={() => void (async () => { await adminApi(`/v1/admin/users/${q.trim()}/status`, { method: "PATCH", body: { status: "suspended" } }); })()}>Suspend</Button>
            <Button size="sm" onClick={() => void (async () => { await adminApi(`/v1/admin/users/${q.trim()}/status`, { method: "PATCH", body: { status: "active" } }); })()}>Activate</Button>
            <Button size="sm" variant="ghost" onClick={() => void adminApi(`/v1/admin/users/${q.trim()}/logout-all`, { method: "POST" })}>Force logout</Button>
          </div>
        </Card>
      ) : <EmptyState icon="👤" title="Search by user ID" message="Detail shows devices, bets, payments and wallet." />}
    </div>
  );
}

export function ConfigPage() {
  const [rows, setRows] = useState<Array<{ key: string; value: unknown }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ key: string; value: string } | null>(null);
  const load = () => adminApi<{ items: Array<{ key: string; value: unknown }> }>("/v1/admin/config").then((r) => setRows(r.items)).catch((e) => setError(e instanceof Error ? e.message : "Could not load config"));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>Platform config</SectionTitle>
      <Card>
        {rows.map((r) => (
          <div key={r.key} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
            <code className="flex-1 text-[var(--text-sm)]">{r.key}</code>
            <code className="text-[var(--text-xs)] text-[var(--text-muted)]">{JSON.stringify(r.value)}</code>
            <Button size="sm" variant="ghost" onClick={() => setEdit({ key: r.key, value: JSON.stringify(r.value) })}>Edit</Button>
          </div>
        ))}
      </Card>
      <ConfirmDialog
        open={!!edit}
        onClose={() => setEdit(null)}
        title={`Update ${edit?.key ?? ""}`}
        body="A diff preview is shown in the audit log. This publishes config.updated."
        confirmLabel="Save"
        onConfirm={async () => {
          if (!edit) return;
          let parsed: unknown = edit.value;
          try { parsed = JSON.parse(edit.value); } catch { parsed = edit.value; }
          await adminApi(`/v1/admin/config/${edit.key}`, { method: "PATCH", body: { value: parsed } });
          setEdit(null);
          load();
        }}
      />
    </div>
  );
}

export function BundlesPage() {
  const [items, setItems] = useState<Array<{ id: number; version: string; active: boolean }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => adminApi<{ items: Array<{ id: number; version: string; active: boolean }> }>("/v1/admin/bundles").then((r) => setItems(r.items)).catch((e) => setError(e instanceof Error ? e.message : "Could not load bundles"));
  useEffect(() => { void load(); }, []);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <Skeleton className="h-40" />;
  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>OTA bundles</SectionTitle>
      {items.length === 0 ? <EmptyState icon="📦" title="No bundles" /> : (
        <Card>
          {items.map((b) => (
            <div key={b.id} className="flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0">
              <span className="flex-1 text-[var(--text-sm)]">v{b.version}</span>
              <Badge tone={b.active ? "success" : "neutral"}>{b.active ? "active" : "inactive"}</Badge>
              <Button size="sm" variant="ghost" onClick={async () => { await adminApi(`/v1/admin/bundles/${b.id}`, { method: "PATCH", body: { active: !b.active } }); load(); }}>{b.active ? "Deactivate" : "Activate"}</Button>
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
    adminApi<{ items: Array<{ id: string; adminId: string; action: string; createdAt: string }> }>("/v1/admin/audit-log?limit=100")
      .then((r) => setItems(r.items)).catch((e) => setError(e instanceof Error ? e.message : "Could not load audit log"));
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

export function AdminLogin() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(null);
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
              const r = await adminApi<{ token: string; adminId: string; role: AdminRole }>("/v1/admin/auth/login", { method: "POST", body: { email, password, totp } });
              setAdminToken(r.token);
              dispatch((await import("../admin-store.js")).login(r));
              navigate("/");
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
