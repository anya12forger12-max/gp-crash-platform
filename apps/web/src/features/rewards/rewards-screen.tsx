import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, EmptyState, ErrorState, Money, Skeleton } from "@gp/ui";
import { Gift, ShieldCheck } from "lucide-react";
import { endpoints } from "../../api/client.js";
import { HoloHeading, HoloPanel, HoloProgress } from "../../components/holo-viz.js";

type VipStatus = Awaited<ReturnType<typeof endpoints.vipStatus>>;
type Progress = Awaited<ReturnType<typeof endpoints.rewardProgress>>;

/** Read-only rewards view. Claiming stays on the existing VIP screen. */
export function RewardsScreen() {
  const navigate = useNavigate();
  const [vip, setVip] = useState<VipStatus | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [monetaryEnabled, setMonetaryEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    setFailed([]);
    void Promise.allSettled([endpoints.vipStatus(), endpoints.rewardProgress(), endpoints.rewards()])
      .then(([vipResult, progressResult, catalogue]) => {
        if (stop) return;
        setFailed([
          vipResult.status === "rejected" ? "VIP status" : null,
          progressResult.status === "rejected" ? "reward progress" : null,
          catalogue.status === "rejected" ? "reward catalogue" : null,
        ].filter((item): item is string => Boolean(item)));
        setVip(vipResult.status === "fulfilled" ? vipResult.value : null);
        setProgress(progressResult.status === "fulfilled" ? progressResult.value : null);
        setMonetaryEnabled(catalogue.status === "fulfilled" ? catalogue.value.monetaryEnabled : false);
        setLoading(false);
      });
    return () => {
      stop = true;
    };
  }, [reloadKey]);

  if (loading) return <div className="grid gap-3 p-3"><Skeleton className="h-40" /><Skeleton className="h-60" /></div>;
  if (failed.length === 3) {
    return <ErrorState message="Rewards data is unavailable. No values have been invented." onRetry={() => setReloadKey((n) => n + 1)} />;
  }

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-4">
      <div>
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--warning)]">
          <Gift size={13} aria-hidden /> Loyalty · simulated environment
        </p>
        <h1 className="mt-1 font-display text-[var(--text-xl)] font-extrabold text-[var(--text)]">Rewards</h1>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          All figures are demo credits from your own account. Nothing here promises a payout.
        </p>
      </div>

      {failed.length ? (
        <div role="status" className="glass rounded-xl px-3 py-2 text-[var(--text-xs)] text-[var(--text-muted)]">
          Could not load: {failed.join(", ")}.{" "}
          <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="font-bold text-[var(--primary)] underline">Retry</button>
        </div>
      ) : null}

      <HoloPanel accent="var(--warning)" scan>
        <HoloHeading eyebrow="Server-reported status" title="VIP progress" />
        {vip ? (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <Badge tone="warning">{vip.tier.name}</Badge>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">
                {vip.nextTier ? `Next tier: ${vip.nextTier.name}` : "Highest tier"}
              </span>
            </div>
            <HoloProgress percent={vip.percentToNext} label="Progress to next VIP tier" />
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <Metric label="Total wagered" value={vip.totalWagered} />
              <Metric label="Rakeback accrued" value={vip.rakebackAccrued} />
              <Metric label="Loyalty coins" value={vip.loyaltyCoins} />
            </div>
            <Button size="sm" variant="ghost" onClick={() => navigate("/vip")} className="mt-4">
              Open VIP lounge
            </Button>
          </>
        ) : (
          <EmptyState icon="👑" title="VIP status unavailable" message="The server did not answer; no progress is shown." />
        )}
      </HoloPanel>

      <HoloPanel accent="var(--success)">
        <HoloHeading eyebrow="Server-reported eligibility" title="Milestone rewards" />
        {!monetaryEnabled ? (
          <p className="mb-3 text-[var(--text-xs)] text-[var(--text-muted)]">
            Monetary rewards are disabled on this server. Only non-monetary milestones are listed.
          </p>
        ) : null}
        {progress && progress.items.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {progress.items.map((item) => (
              <li key={item.reward.code} className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-2)]/60 p-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-[var(--text-sm)] font-semibold text-[var(--text)]">{item.reward.name}</span>
                  <span className="block text-[var(--text-xs)] text-[var(--text-muted)]">{item.reward.description}</span>
                  {item.reason ? <span className="mt-1 block text-[var(--text-xs)] text-[var(--warning)]">{item.reason}</span> : null}
                </span>
                <Badge tone={item.status === "claimable" ? "success" : "neutral"}>
                  {item.status === "claimable" ? "Available" : "Locked"}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon="🏅" title={progress ? "No active rewards" : "Reward progress unavailable"} message={progress ? "The server returned no active milestones." : "Nothing has been substituted for missing data."} />
        )}
      </HoloPanel>

      <p className="flex items-center gap-1.5 text-[var(--text-xs)] text-[var(--text-muted)]">
        <ShieldCheck size={13} aria-hidden /> Rewards are granted by the server under its own eligibility rules; this screen never decides or credits anything.
      </p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface-2)]/60 p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{label}</p>
      <div className="mt-1 text-[var(--text-sm)] font-bold text-[var(--text)]">
        <Money value={value} size="sm" sign="none" />
      </div>
    </div>
  );
}
