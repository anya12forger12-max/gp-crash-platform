import { useEffect, useState } from "react";
import { Card, Chip, EmptyState, ErrorState, Money, Multiplier, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { useSelector } from "react-redux";
import type { RootState } from "../../app/store.js";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import { Trophy } from "lucide-react";

type Entry = { rank: number; userId: string; username: string; totalPayout: string; bestMultiplier: string };

export function LeaderboardScreen({ compact = false }: { compact?: boolean }) {
  const { user } = useSelector((s: RootState) => s.session);
  const [period, setPeriod] = useState<"daily" | "weekly">("daily");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEntries(null);
    endpoints.leaderboard(period)
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load leaderboard"));
  }, [period]);

  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;

  const rows = compact ? (entries ?? []).slice(0, 5) : (entries ?? []);

  return (
    <PageFrame className={compact ? "p-0" : ""}>
      {!compact ? (
        <>
          <PageIntro
            eyebrow="Settled results"
            title="Leaderboard"
            artwork={ART.vip}
            description="Ranked only from settled results returned by the history service."
          />
          <div className="flex gap-2">
            <Chip active={period === "daily"} onClick={() => setPeriod("daily")} className="flex-1">Daily</Chip>
            <Chip active={period === "weekly"} onClick={() => setPeriod("weekly")} className="flex-1">Weekly</Chip>
          </div>
        </>
      ) : null}
      {!entries ? (
        <div className="flex flex-col gap-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState icon={<Trophy size={28} aria-hidden />} title="No winners yet" message="Settled wins will appear here." />
      ) : (
        <Card>
          {rows.map((e) => (
            <div
              key={e.rank}
              className={[
                "flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0",
                user?.id === e.userId ? "bg-[color-mix(in_srgb,var(--warning)_10%,transparent)]" : "",
              ].join(" ")}
            >
              <span className="tabular-nums w-8 text-center font-bold">{e.rank}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-sm)]">{e.username}{user?.id === e.userId ? " (you)" : ""}</span>
              <Multiplier value={Number(e.bestMultiplier)} size="sm" />
              <Money value={e.totalPayout} size="sm" />
            </div>
          ))}
        </Card>
      )}
    </PageFrame>
  );
}
