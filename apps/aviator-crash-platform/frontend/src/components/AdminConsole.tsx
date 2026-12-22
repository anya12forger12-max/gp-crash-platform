import { useCallback, useEffect, useRef, useState } from "react";
import { apiUrl } from "../lib/api";
import { useDialog } from "../lib/use-dialog";

/* ========================================================================
   Admin console (operator back office).

   Talks to the admin API with X-Admin-Key:
     GET  /v1/admin/reports
     GET  /v1/admin/players/:id
     POST /v1/admin/players/:id/block | unblock | limits
   ======================================================================== */

interface Report {
  from: string;
  to: string;
  bets: number;
  turnover: string;
  payout: string;
  ggr: string;
  observedRtp: string;
  declaredRtp: string;
}

interface PlayerData {
  player: { id: string; operator_id: string; status: string; currency: string };
  limits: { max_stake?: string; daily_loss?: string; session_minutes?: number } | null;
  bets: Array<{ id: string; stake: string; payout: string; status: string; placed_at: string }>;
}

export function AdminConsole({ onClose }: { onClose: () => void }) {
  const dialogRef = useDialog(onClose);
  const [adminKey, setAdminKey] = useState(() => sessionStorage.getItem("adminKey") ?? "");
  const [remember, setRemember] = useState(() => sessionStorage.getItem("adminKey") !== null);
  const [authed, setAuthed] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [alerts, setAlerts] = useState<Array<{ id: string; type: string; severity: string; message: string; created_at: string }>>([]);
  const [playerId, setPlayerId] = useState("demo_player");
  const [player, setPlayer] = useState<PlayerData | null>(null);
  const [maxStake, setMaxStake] = useState("");
  const [dailyLoss, setDailyLoss] = useState("");
  const [sessionMinutes, setSessionMinutes] = useState("");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const call = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const res = await fetch(apiUrl(path), {
        ...init,
        headers: {
          "x-admin-key": adminKey,
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.headers ?? {}),
        },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      return body;
    },
    [adminKey],
  );

  const loadReport = useCallback(async () => {
    const body = await call("/v1/admin/reports");
    setReport(body.data as Report);
  }, [call]);

  const signIn = async () => {
    setError("");
    try {
      await loadReport();
      // The key is kept in memory by default; persisting it for the tab
      // (survives a reload, dies with the tab) is opt-in.
      if (remember) sessionStorage.setItem("adminKey", adminKey);
      else sessionStorage.removeItem("adminKey");
      setAuthed(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const signOut = () => {
    sessionStorage.removeItem("adminKey");
    setAdminKey("");
    setAuthed(false);
    setReport(null);
    setPlayer(null);
  };

  const loadAlerts = async () => {
    setError("");
    try {
      const body = await call("/v1/admin/alerts?limit=20");
      setAlerts(body.data?.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const lookup = async (id = playerId) => {    setError("");
    try {
      const body = await call(`/v1/admin/players/${encodeURIComponent(id)}`);
      setPlayer(body.data as PlayerData);
      setMaxStake(body.data?.limits?.max_stake ?? "");
      setDailyLoss(body.data?.limits?.daily_loss ?? "");
      setSessionMinutes(body.data?.limits?.session_minutes?.toString() ?? "");
    } catch (e) {
      setPlayer(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const setStatus = async (action: "block" | "unblock") => {
    setError("");
    try {
      await call(`/v1/admin/players/${encodeURIComponent(playerId)}/${action}`, {
        method: "POST",
        body: action === "block" ? JSON.stringify({ reason: "admin console", selfExclusion: false }) : undefined,
      });
      await lookup();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const saveLimits = async () => {
    setError("");
    try {
      await call(`/v1/admin/players/${encodeURIComponent(playerId)}/limits`, {
        method: "POST",
        body: JSON.stringify({
          maxStake: maxStake || undefined,
          dailyLoss: dailyLoss || undefined,
          sessionMinutes: sessionMinutes ? Number(sessionMinutes) : undefined,
        }),
      });
      await lookup();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Refresh the report every 5s while signed in.
  useEffect(() => {
    if (!authed) return;
    loadReport().catch(() => undefined);
    timerRef.current = setInterval(() => loadReport().catch(() => undefined), 5000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [authed, loadReport]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Admin console" style={{ maxWidth: 680 }}>
        <div className="close-row">
          <h2>Operator console</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {!authed ? (
          <>
            <label htmlFor="admin-key">Admin API key</label>
            <input
              id="admin-key"
              type="password"
              value={adminKey}
              onChange={(e) => setAdminKey(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && signIn()}
              placeholder="X-Admin-Key"
              autoComplete="off"
              spellCheck={false}
            />
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                style={{ width: "auto" }}
              />
              Remember the key in this tab (cleared when the tab closes)
            </label>
            <button className="action-btn bet" style={{ marginTop: 12, width: "100%" }} onClick={signIn}>
              SIGN IN
            </button>
          </>
        ) : (
          <>
            <h3>Live report (refreshes every 5s)</h3>
            <button className="icon-btn" onClick={signOut} style={{ marginBottom: 8 }}>
              Sign out
            </button>
            {report ? (
              <div className="verify-result" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                <Metric label="Bets" value={String(report.bets)} />
                <Metric label="Turnover" value={report.turnover} />
                <Metric label="Payout" value={report.payout} />
                <Metric label="GGR" value={report.ggr} />
                <Metric label="Observed RTP" value={report.observedRtp} />
                <Metric label="Declared RTP" value={report.declaredRtp} />
              </div>
            ) : (
              <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading…</div>
            )}

            <h3>
              Operator alerts{" "}
              <button className="icon-btn" onClick={loadAlerts}>
                Load
              </button>
            </h3>
            {alerts.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No alerts loaded.</div>
            ) : (
              <div
                className="verify-result"
                style={{ maxHeight: 160, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}
              >
                {alerts.map((a) => (
                  <div key={a.id} style={{ fontSize: 12 }}>
                    <b style={{ color: a.severity === "critical" ? "var(--crash)" : "var(--text-muted)" }}>
                      {a.type}
                    </b>{" "}
                    {a.message}{" "}
                    <span style={{ color: "var(--text-muted)" }}>{a.created_at}</span>
                  </div>
                ))}
              </div>
            )}

            <h3>Player</h3>
            <div style={{ display: "flex", gap: 6 }}>
              <input value={playerId} onChange={(e) => setPlayerId(e.target.value)} placeholder="player id" />
              <button className="icon-btn" onClick={() => lookup()}>Lookup</button>
            </div>

            {player && (
              <div className="verify-result">
                <div>
                  <b>{player.player.id}</b>{" "}
                  <span
                    style={{
                      color:
                        player.player.status === "active" ? "var(--win)" : "var(--crash)",
                      fontWeight: 700,
                    }}
                  >
                    {player.player.status}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}> · {player.player.currency}</span>
                </div>

                <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                  <button className="icon-btn" onClick={() => setStatus("block")}>Block</button>
                  <button className="icon-btn" onClick={() => setStatus("unblock")}>Unblock</button>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 10 }}>
                  <div>
                    <label htmlFor="lim-stake" style={{ margin: 0 }}>Max stake</label>
                    <input id="lim-stake" value={maxStake} onChange={(e) => setMaxStake(e.target.value)} placeholder="none" />
                  </div>
                  <div>
                    <label htmlFor="lim-loss" style={{ margin: 0 }}>Daily loss</label>
                    <input id="lim-loss" value={dailyLoss} onChange={(e) => setDailyLoss(e.target.value)} placeholder="none" />
                  </div>
                  <div>
                    <label htmlFor="lim-min" style={{ margin: 0 }}>Session (min)</label>
                    <input id="lim-min" value={sessionMinutes} onChange={(e) => setSessionMinutes(e.target.value)} placeholder="none" />
                  </div>
                </div>
                <button className="icon-btn" style={{ marginTop: 8 }} onClick={saveLimits}>Save limits</button>

                <div style={{ marginTop: 10, color: "var(--text-muted)" }}>Recent bets</div>
                {player.bets.length === 0 && <div style={{ color: "var(--text-muted)" }}>No bets</div>}
                {player.bets.slice(0, 5).map((b) => (
                  <div key={b.id} style={{ display: "flex", justifyContent: "space-between", fontFamily: "var(--font-num)", fontSize: 12 }}>
                    <span>{b.stake}</span>
                    <span>{b.payout}</span>
                    <span style={{ color: b.status === "won" ? "var(--win)" : "var(--text-muted)" }}>{b.status}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {error && <div style={{ color: "var(--crash)", marginTop: 10, fontSize: 13 }}>{error}</div>}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ color: "var(--text-muted)", fontSize: 11 }}>{label}</div>
      <div className="num" style={{ fontWeight: 700 }}>{value}</div>
    </div>
  );
}
