import { useDispatch, useSelector } from "react-redux";
import {
  Button,
  Card,
  InlineMessage,
  Input,
  SectionTitle,
  Badge,
  Switch,
  getCursorEnabled,
  setCursorEnabled,
} from "@gp/ui";
import { LogOut, Copy, Check } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AppDispatch, RootState } from "../../app/store.js";
import { logoutSession } from "../../lib/logout.js";
import { getApiBase, saveApiBase } from "../../api/config.js";
import { ThemeSettings, MultiplierLegend } from "./theme-settings.js";

export function SettingsScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { user, theme } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [copied, setCopied] = useState(false);
  const [gatewayUrl, setGatewayUrl] = useState(getApiBase());
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [customCursor, setCustomCursorState] = useState(getCursorEnabled);

  const saveGateway = async () => {
    try {
      if (!(await saveApiBase(gatewayUrl))) {
        setGatewayError("Enter a full https:// address. Plain http:// is only allowed for local debug gateways.");
        return;
      }
    } catch (e) {
      // Preferences can reject (locked-down WebView / full storage). Since this
      // runs from onClick/onKeyDown through void, an uncaught rejection would
      // leave the button looking dead with no visible reason.
      setGatewayError(e instanceof Error ? `Could not save the gateway: ${e.message}` : "Could not save the gateway.");
      return;
    }
    // A reload re-runs boot, which applies the saved URL to REST and realtime.
    window.location.reload();
  };

  return (
    <div className="flex flex-col gap-4 p-3">
      <ThemeSettings />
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
              aria-label={copied ? "Referral code copied" : "Copy referral code"}
              className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] border border-[var(--border)] px-3"
              onClick={() => {
                const code = (user?.username ?? "").toUpperCase().slice(0, 8);
                void navigator.clipboard?.writeText(code);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <span className="tabular-nums font-bold">{(user?.username ?? "").toUpperCase().slice(0, 8)}</span>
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
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center underline" to="/responsible-gaming">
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
        <div className="flex min-h-[var(--tap-min)] items-center justify-between gap-3 border-b border-[var(--border)] pb-2">
          <span className="text-[var(--text-sm)] text-[var(--text-muted)]">Custom cursor</span>
          <Switch
            label="Custom cursor"
            value={customCursor}
            onChange={(next) => {
              setCustomCursorState(next);
              setCursorEnabled(next);
            }}
          />
        </div>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Neon cursor on desktop only — automatically off for touch, reduced motion, and in text fields.
        </p>
      </Card>

      <Card className="flex flex-col gap-3 p-3">
        <SectionTitle>Connection</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          Address of the game server. The app checks the published address at startup; saving a custom
          value here overrides it permanently. Use <code>https://</code> for an installed app.
        </p>
        <Input
          label="Gateway URL"
          value={gatewayUrl}
          onChange={(e) => {
            setGatewayUrl(e.target.value);
            setGatewayError(null);
          }}
          placeholder="https://192.168.1.42:8443"
          onKeyDown={(e) => {
            if (e.key === "Enter") void saveGateway();
          }}
        />
        {gatewayError ? <InlineMessage tone="error">{gatewayError}</InlineMessage> : null}
        <Button variant="primary" className="min-h-11" onClick={() => void saveGateway()}>
          Save and reconnect
        </Button>
      </Card>

      <Card className="flex flex-col gap-2 p-3">
        <SectionTitle>Legal</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          Demo copy — pending legal review. Read before playing.
        </p>
        <div className="flex flex-col gap-2">
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/terms">
            Terms of Service
          </Link>
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/privacy">
            Privacy Policy
          </Link>
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/disclaimer">
            Legal Disclaimer
          </Link>
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/intellectual-property">
            Intellectual Property
          </Link>
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/age-verification">
            Age Verification
          </Link>
          <Link className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/refund-cancellation">
            Refund &amp; Cancellation
          </Link>
        </div>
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
              onClick={async () => {
                await logoutSession(dispatch);
                navigate("/login");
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
