import { useDispatch, useSelector } from "react-redux";
import { Button, Card, SectionTitle, Badge } from "@gp/ui";
import { LogOut, Copy, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  DISCOVERY_CATEGORIES,
  favoriteCategoryToggled,
  preferencesReset,
  recommendationsToggled,
  type AppDispatch,
  type RootState,
} from "../../app/store.js";
import { logoutSession } from "../../lib/logout.js";
import { endpoints } from "../../api/client.js";
import { ThemeSettings, MultiplierLegend } from "./theme-settings.js";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";

export function SettingsScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { user, theme } = useSelector((s: RootState) => s.session);
  const favoriteCategories = useSelector((s: RootState) => s.preferences.favoriteCategories);
  const showRecommendations = useSelector((s: RootState) => s.preferences.showRecommendations);
  const navigate = useNavigate();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [copied, setCopied] = useState(false);
  const [referralCode, setReferralCode] = useState<string | null>(null);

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
    <PageFrame>
      <PageIntro
        eyebrow="Preferences & account"
        title="Settings"
        artwork={ART.casino}
        description="Appearance, account details and responsible-play controls. Local choices stay on this device."
      />
      <ThemeSettings />

      <Card className="flex flex-col gap-3 p-3">
        <SectionTitle>Discovery preferences</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          These choices are stored only on this device. They change which games are suggested and how they are ordered — never the odds, the catalog, or any payout. You can turn suggestions off and still see every game.
        </p>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="mb-2 text-[var(--text-xs)] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Categories you are interested in
          </legend>
          {DISCOVERY_CATEGORIES.map((category) => {
            const active = favoriteCategories.includes(category);
            return (
              <button
                key={category}
                type="button"
                aria-pressed={active}
                onClick={() => dispatch(favoriteCategoryToggled(category))}
                className={`min-h-11 rounded-full border px-3 text-[var(--text-sm)] font-semibold transition-colors ${
                  active
                    ? "border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_16%,transparent)] text-[var(--primary)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                {category}
              </button>
            );
          })}
        </fieldset>
        <button
          type="button"
          role="switch"
          aria-checked={showRecommendations}
          onClick={() => dispatch(recommendationsToggled(!showRecommendations))}
          className="flex min-h-11 items-center justify-between rounded-[var(--radius-input)] border border-[var(--border)] px-3 text-left"
        >
          <span className="text-[var(--text-sm)] font-semibold">Show suggestions in Discover</span>
          <span className="text-[var(--text-xs)] font-bold uppercase tracking-wider text-[var(--accent)]">
            {showRecommendations ? "On" : "Off"}
          </span>
        </button>
        {confirmReset ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--text-sm)]">Clear all local choices?</span>
            <Button variant="danger" onClick={() => { dispatch(preferencesReset()); setConfirmReset(false); }}>Clear</Button>
            <Button variant="ghost" onClick={() => setConfirmReset(false)}>Cancel</Button>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmReset(true)}>Reset local preferences</Button>
        )}
      </Card>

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

      <Card className="flex flex-col gap-2 p-3">
        <SectionTitle>Legal</SectionTitle>
        <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
          The documents that govern your use of NeonVegas. These are templates pending legal review — read
          before playing.
        </p>
        <div className="flex flex-col gap-2">
          <Link className="inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/terms">
            Terms of Service
          </Link>
          <Link className="inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/privacy">
            Privacy Policy
          </Link>
          <Link className="inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/disclaimer">
            Legal Disclaimer
          </Link>
          <Link className="inline-flex min-h-11 items-center text-[var(--text-sm)] font-semibold text-[var(--info)] underline" to="/legal/refunds">
            Refund &amp; Cancellation Policy
          </Link>
        </div>
      </Card>

      {confirmLogout ? (
        <Card className="flex flex-col gap-3 p-3">
          <p className="text-[var(--text-sm)] font-semibold">Log out of NeonVegas?</p>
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
    </PageFrame>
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
