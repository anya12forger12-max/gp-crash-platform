import { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { Button, Card, CopyField, EmptyState, SectionTitle, Skeleton, ErrorState, Stat, Money } from "@gp/ui";
import { Share2, Gift, Users } from "lucide-react";
import { api, type RootState } from "../helpers.js";
import { referralDeepLink } from "./referral-capture.js";

interface ReferralInfo {
  code: string;
  link: string;
  /** API echo only; navigation reconstructs the link from `code`. */
  deepLink: string;
}

interface TierStat {
  tierLevel: number;
  referredCount: number;
  commissionPercent: string;
  earned: string;
}

interface Stats {
  tiers: TierStat[];
  totalEarned: string;
  pendingClaim: string;
}

const TIER_LABEL: Record<number, string> = { 1: "Direct", 2: "Second level", 3: "Third level" };

export function ReferralScreen() {
  const { online } = useSelector((s: RootState) => s.session);
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);

  const load = () => {
    setError(null);
    void Promise.all([
      api<ReferralInfo>("/v1/referral/code"),
      api<Stats>("/v1/referral/stats"),
    ])
      .then(([code, s]) => {
        setInfo(code);
        setStats(s);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load referral details"));
  };

  useEffect(load, []);

  const share = () => {
    if (!info) return;
    const text = `Join me on Aviator — use my code ${info.code}: ${info.link}`;
    // native share sheet inside the APK, clipboard elsewhere
    if (navigator.share) {
      void navigator.share({ title: "Aviator", text, url: info.link }).catch(() => undefined);
    } else {
      void navigator.clipboard?.writeText(text);
    }
  };

  const claim = async () => {
    setClaiming(true);
    try {
      await api("/v1/referral/claim", { method: "POST" });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setClaiming(false);
    }
  };

  // Reconstructed locally from the validated code. Never navigate to the
  // API-provided `deepLink` itself: a tampered response could point _self at
  // any scheme or host. An invalid code simply disables the button.
  const safeDeepLink = info ? referralDeepLink(info.code) : null;

  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="flex flex-col gap-4 p-3">
      <Card
        className="flex flex-col gap-3 p-4"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--success) 16%, var(--surface)), var(--surface))" }}
      >
        <div className="flex items-center gap-2">
          <Gift size={20} style={{ color: "var(--success)" }} />
          <h1 className="text-[var(--text-lg)] font-bold">Refer & earn</h1>
        </div>
        {info ? (
          <>
            <CopyField label="Your referral code" value={info.code} />
            <CopyField label="Share link" value={info.link} />
            <div className="flex gap-2">
              <Button variant="success" className="flex-1" onClick={share} disabled={!online}>
                <Share2 size={16} /> Share
              </Button>
              <Button
                variant="ghost"
                disabled={!safeDeepLink}
                onClick={() => {
                  if (safeDeepLink) window.open(safeDeepLink, "_self");
                }}
                title="Opens the installed app"
              >
                Open app
              </Button>
            </div>
          </>
        ) : (
          <Skeleton className="h-20" />
        )}
      </Card>

      {stats ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Stat icon="💰" label="Total earned" value={<Money value={stats.totalEarned} size="sm" sign="none" />} />
            <Stat icon="⏳" label="Ready to claim" value={<Money value={stats.pendingClaim} size="sm" sign="none" />} />
          </div>

          <Card className="flex flex-col gap-3 p-3">
            <SectionTitle>Your tiers</SectionTitle>
            {stats.tiers.length === 0 ? (
              <EmptyState
                icon="👥"
                title="No referrals yet"
                message="Share your code. You earn on every bet your referrals win."
              />
            ) : (
              stats.tiers.map((tier) => (
                <div key={tier.tierLevel} className="flex items-center gap-3 border-b border-[var(--border)] py-2 last:border-0">
                  <span
                    aria-hidden
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[var(--text-sm)] font-bold text-white"
                    style={{ background: ["var(--success)", "var(--info)", "var(--mult-mid)"][tier.tierLevel - 1] ?? "var(--text-muted)" }}
                  >
                    {tier.tierLevel}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[var(--text-sm)] font-semibold">{TIER_LABEL[tier.tierLevel] ?? `Tier ${tier.tierLevel}`}</p>
                    <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                      {tier.commissionPercent}% of each win
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="flex items-center justify-end gap-1 text-[var(--text-sm)] font-semibold">
                      <Users size={12} /> {tier.referredCount}
                    </p>
                    <Money value={tier.earned} size="sm" sign="none" className="text-[var(--text-muted)]" />
                  </div>
                </div>
              ))
            )}
            {Number(stats.pendingClaim) > 0 ? (
              <Button variant="success" fullWidth loading={claiming} onClick={() => void claim()}>
                Claim {stats.pendingClaim}
              </Button>
            ) : null}
          </Card>
        </>
      ) : (
        <Skeleton className="h-40" />
      )}

      <Card className="p-3">
        <SectionTitle>How it works</SectionTitle>
        <ul className="flex flex-col gap-2 text-[var(--text-sm)] text-[var(--text-muted)]">
          <li>1. Share your code or link with a friend.</li>
          <li>2. They enter it when they create their account.</li>
          <li>3. You earn a percentage of every win they cash out — across three levels.</li>
          <li>4. Claim whenever you like; commission goes straight to your balance.</li>
        </ul>
      </Card>
    </div>
  );
}
