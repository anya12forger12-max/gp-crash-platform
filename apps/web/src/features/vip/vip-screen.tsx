import { useEffect, useState } from "react";
import { Button, SectionTitle, Skeleton, ErrorState, Money, ProgressBar, Badge } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { useDispatch } from "react-redux";
import { balanceUpdated } from "../../app/store.js";
import type { AppDispatch } from "../../app/store.js";
import { EnvironmentBackground, HolographicPanel, NeonIndicator } from "../../components/spatial/index.js";
import { MotionFeedback } from "../../motion/index.js";

type Status = {
  tier: { id: number; name: string; level: number; rakebackPercent?: string };
  nextTier: { id: number; name: string; level: number } | null;
  totalWagered: string; percentToNext: number; wageredToNext: string;
  rakebackAccrued: string; loyaltyCoins: string;
};
type Tier = { id: number; name: string; level: number; minWager: string; rakebackPercent: string; loyaltyCoinRate: string };

export function VipScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const [status, setStatus] = useState<Status | null>(null);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [claimed, setClaimed] = useState<string | null>(null);

  const load = () => {
    setError(null);
    Promise.all([endpoints.vipStatus(), endpoints.vipTiers()])
      .then(([s, t]) => { setStatus(s); setTiers(t.items); })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load VIP"));
  };
  useEffect(load, []);

  const claim = async () => {
    setClaiming(true);
    try {
      const r = await endpoints.claimRakeback();
      setClaimed(r.claimed);
      load();
      const b = await endpoints.balance();
      dispatch(balanceUpdated(b.balance));
    } catch (e) { setError(e instanceof Error ? e.message : "Claim failed"); }
    finally { setClaiming(false); }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!status) return <div className="p-3"><Skeleton className="h-40" /></div>;

  const hasRakeback = Number(status.rakebackAccrued) > 0;

  return (
    <div className="game-stage relative isolate p-3">
      <EnvironmentBackground scene="vip" className="game-stage__environment" />
      <div className="motion-enter relative z-10 flex flex-col gap-4">
      <SectionTitle>VIP Club</SectionTitle>
      <HolographicPanel tone="gold" className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-3">
          <span className="grid h-12 w-12 place-items-center rounded-xl text-2xl" style={{ background: "linear-gradient(135deg, var(--warning), var(--primary))" }}>👑</span>
          <div>
            <p className="flex items-center gap-2 text-[var(--text-lg)] font-bold">
              <NeonIndicator active tone="gold" /> {status.tier.name}
            </p>
            <Badge tone="info">Level {status.tier.level}</Badge>
          </div>
        </div>
        <div className="flex justify-between text-[var(--text-sm)]">
          <span className="text-[var(--text-muted)]">Total wagered</span>
          <Money value={status.totalWagered} size="sm" sign="none" />
        </div>
        <ProgressBar percent={status.percentToNext} label={`${Math.round(status.percentToNext)}% to next tier`} />
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          {status.nextTier
            ? `${Math.round(status.percentToNext)}% to ${status.nextTier.name} — ${status.wageredToNext} more to wager`
            : "Top tier reached"}
        </p>
      </HolographicPanel>

      <div className="grid grid-cols-2 gap-2">
        <HolographicPanel tone="cyan" className="p-3">
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Rakeback</p>
          <Money value={status.rakebackAccrued} size="lg" sign="none" />
          <Button fullWidth size="sm" loading={claiming} disabled={!hasRakeback} onClick={() => void claim()} className="mt-2">
            Claim
          </Button>
          {claimed ? (
            <MotionFeedback state={claimed} role="status" ariaLive="polite" className="mt-1 text-center text-[var(--text-xs)] text-[var(--success)]">
              Claimed {claimed} ✓
            </MotionFeedback>
          ) : null}
        </HolographicPanel>
        <HolographicPanel tone="cyan" className="p-3">
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Loyalty coins</p>
          <Money value={status.loyaltyCoins} size="lg" sign="none" />
        </HolographicPanel>
      </div>

      <HolographicPanel tone="cyan" className="p-3">
        <SectionTitle>All tiers</SectionTitle>
        {tiers.length === 0 ? <p className="text-[var(--text-sm)] text-[var(--text-muted)]">No tiers configured</p> : (
          <ul className="flex flex-col divide-y divide-[var(--border)]">
            {tiers.map((t) => (
              <li key={t.id} className={["flex items-center justify-between gap-2 py-2", t.id === status.tier.id ? "font-bold text-[var(--warning)]" : ""].join(" ")}>
                <span>{t.name}{t.id === status.tier.id ? " (current)" : ""}</span>
                <span className="text-right text-[var(--text-xs)]">
                  <Money value={t.minWager} size="sm" sign="none" /> · {t.rakebackPercent}% · {t.loyaltyCoinRate} credit
                </span>
              </li>
            ))}
          </ul>
        )}
      </HolographicPanel>
      </div>
    </div>
  );
}
