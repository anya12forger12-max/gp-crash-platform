import { useDispatch, useSelector } from "react-redux";
import { Button, Card, Input, SectionTitle, Badge } from "@gp/ui";
import { LogOut, Copy, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { sessionCleared, type AppDispatch, type RootState } from "../../app/store.js";
import { logoutSession } from "../../lib/logout.js";
import { endpoints } from "../../api/client.js";
import { getApiBase, saveApiBase } from "../../api/config.js";
import { ThemeSettings, MotionSettings, MultiplierLegend } from "./theme-settings.js";

export function SettingsScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { user, theme } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [copied, setCopied] = useState(false);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [gateway, setGateway] = useState(getApiBase());
  const [gatewayMsg, setGatewayMsg] = useState<string | null>(null);
  const [gatewayErr, setGatewayErr] = useState<string | null>(null);
  const saveGateway = async () => {
    setGatewayMsg(null);
    setGatewayErr(null);
    try {
      // An empty field clears nothing: validateApiBase refuses it, and the
      // same-origin/default origin stays in place.
      const ok = await saveApiBase(gateway);
      if (!ok) {
        setGatewayErr("Enter an http(s) origin, for example https://gateway.example.com");
        return;
      }
      setGatewayMsg("Saved. Reloading to reconnect…");
      // REST reads the origin per request, but the open socket is bound to the
      // old one; a reload reconnects both against the saved value.
      setTimeout(() => window.location.reload(), 800);
    } catch {
      setGatewayErr("Could not save the gateway on this device.");
    }
  };

  // The code uses a dedicated alphabet and is issued by the referral service;
  // deriving it from the username used to show players a code that could never
  // be redeemed.
  useEffect(() => {
    let alive = true;
    void endpoints.referralCode()
      .then((info) => { if (alive) setReferralCode(info.code); })
      .catch(() => { if (alive) setReferralCode(null); });
    return () => { alive = false; };
  }, []);

  return (
    <div className="flex flex-col gap-4 p-3">
      <ThemeSettings />
      <MotionSettings />
      <MultiplierLegend />

      <Card className="flex flex-col gap-3 p-3">
        <SectionTitle>Account</SectionTitle>
        <Row label="Username" value={user?.username ?? "—"} />
        <Row label="Role" value={user?.role ?? "player"} />
        <Row
          label="Your referral code"
          value={
            <button
              type="button"
              className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] border border-[var(--border)] px-3"
              disabled={!referralCode}
              onClick={() => {
                if (!referralCode) return;
                void navigator.clipboard?.writeText(referralCode);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <span className="tabular-nums font-bold">{referralCode ?? "Loading…"}</span>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          }
        />
      </Card>

      <Card className="flex flex-col gap-3 p-3">
        <SectionTitle>Play responsibly</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          Every round is provably fair — verify any result before you play. Set deposit limits, take
          breaks, and never chase a loss. If gambling stops being fun, take a break. These controls are
          under{" "}
          {/* a router Link, not an <a href>: a full page load would re-run the splash
              and the session gate, which is a poor thing to do behind a responsible-
              gambling link */}
          <Link className="underline" to="/responsible-gaming">
            Play Responsibly
          </Link>
          : your limits can be tightened at any time, and self-exclusion refuses every bet immediately.
        </p>
        <div className="flex flex-wrap gap-2">
          <Badge tone="info">18+ only</Badge>
          <Badge tone="warning">Odds are always visible</Badge>
          <Badge tone="success">Provably fair</Badge>
        </div>
      </Card>

      <Card className="flex flex-col gap-2 p-3">
        <SectionTitle>App</SectionTitle>
        <Row label="Version" value={import.meta.env.VITE_APP_VERSION ?? "1.0.0"} />
        <Row label="Theme" value={theme} />
      </Card>

      <Card className="flex flex-col gap-3 p-3">
        <SectionTitle>Connection</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          Address of the game server. The app checks the published address at startup; saving a custom
          value here overrides it permanently. Use <code>https://</code> for an installed app.
        </p>
        <Input
          label="Gateway URL"
          value={gateway}
          onChange={(e) => setGateway(e.target.value)}
          placeholder="https://gateway.example.com"
          error={gatewayErr ?? undefined}
          success={gatewayMsg ?? undefined}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void saveGateway()}>Save gateway</Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-2 p-3">
        <SectionTitle>Legal</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          The documents that govern your use of Aviator. These are templates pending legal review — read
          before playing.
        </p>
        <div className="flex flex-col gap-2">
          <Link className="text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/terms">
            Terms of Service
          </Link>
          <Link className="text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/privacy">
            Privacy Policy
          </Link>
          <Link className="text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/disclaimer">
            Legal Disclaimer
          </Link>
          <a
            className="text-[var(--text-sm)] font-semibold text-[var(--info)] underline"
            href="/legal/legaldocuments.pdf"
            target="_blank"
            rel="noreferrer"
          >
            Legal Documents (PDF)
          </a>
          <a
            className="text-[var(--text-sm)] font-semibold text-[var(--info)] underline"
            href="/legal/aviator-legal-compliance.pdf"
            target="_blank"
            rel="noreferrer"
          >
            Legal &amp; Compliance Phasing (PDF)
          </a>
        </div>
      </Card>

      <Card className="flex flex-col gap-3 border-[color-mix(in_srgb,var(--danger)_45%,var(--border))] p-3">
        <SectionTitle>Danger zone</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          Closing your account erases your identity data, revokes every session and notifies the
          services that hold your data. Financial records required for audit are retained.
        </p>
        {confirmDelete ? (
          <div className="flex flex-col gap-2">
            <p className="text-[var(--text-sm)] font-semibold">Close your account permanently?</p>
            {deleteError ? <p role="alert" className="text-[var(--text-sm)] font-bold text-[var(--danger)]">{deleteError}</p> : null}
            <div className="flex gap-2">
              <Button variant="ghost" className="flex-1" disabled={deleteBusy} onClick={() => { setConfirmDelete(false); setDeleteError(null); }}>
                Cancel
              </Button>
              <Button
                variant="danger"
                className="flex-1"
                loading={deleteBusy}
                onClick={() => {
                  setDeleteBusy(true);
                  setDeleteError(null);
                  void endpoints.closeAccount()
                    .then(() => {
                      dispatch(sessionCleared());
                      navigate("/");
                    })
                    .catch((e) => setDeleteError(e instanceof Error ? e.message : "Could not close the account"))
                    .finally(() => setDeleteBusy(false));
                }}
              >
                Close account
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="danger" fullWidth onClick={() => setConfirmDelete(true)}>
            Close account and erase data
          </Button>
        )}
      </Card>

      {confirmLogout ? (
        <Card className="flex flex-col gap-3 p-3">
          <p className="text-[var(--text-sm)] font-semibold">Log out of Aviator?</p>
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => setConfirmLogout(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              onClick={() => {
                void logoutSession(dispatch).finally(() => navigate("/login"));
              }}
            >
              <LogOut size={16} /> Log out
            </Button>
          </div>
        </Card>
      ) : (
        <Button variant="ghost" fullWidth onClick={() => setConfirmLogout(true)}>
          <LogOut size={16} /> Log out
        </Button>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-h-[var(--tap-min)] items-center justify-between border-b border-[var(--border)] pb-2 last:border-0 last:pb-0">
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">{value}</span>
    </div>
  );
}
