import { useEffect, useState } from "react";
import { Card, Chip, EmptyState, ErrorState, Money, Multiplier, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type Entry = { rank: number; username: string; totalPayout: string; bestMultiplier: string; isSelf?: boolean };

export function LeaderboardScreen({ compact = false }: { compact?: boolean }) {
  const [period, setPeriod] = useState<"daily" | "weekly">("daily");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    // A failure from the previous period must not survive a period change or a
    // manual retry; and a slow answer from the old period must not overwrite the
    // new period's rows after the user has switched tabs.
    let active = true;
    setError(null);
    setEntries(null);
    endpoints.leaderboard(period)
      .then((r) => {
        if (active) setEntries(r.entries);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "Could not load leaderboard");
      });
    return () => {
      active = false;
    };
  }, [period, reloadKey]);

  // Retry refetches through the effect instead of reloading the whole SPA
  // (which would re-run the splash/OTA gate for a single failed query). The
  // period tabs stay mounted so the player can switch period out of an error.
  const retry = () => setReloadKey((n) => n + 1);
  const rows = compact ? (entries ?? []).slice(0, 5) : (entries ?? []);

  return (
    <div className="flex flex-col gap-4 p-3">
      {!compact ? (
        <div className="flex gap-2">
          <Chip active={period === "daily"} onClick={() => setPeriod("daily")} className="flex-1">Daily</Chip>
          <Chip active={period === "weekly"} onClick={() => setPeriod("weekly")} className="flex-1">Weekly</Chip>
        </div>
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={retry} />
      ) : !entries ? (
        <div className="flex flex-col gap-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState icon="🏆" title="No winners yet" message="Settled wins will appear here." />
      ) : (
        <Card>
          {rows.map((e) => (
            <div
              key={e.rank}
              className={[
                "flex items-center gap-3 border-b border-[var(--border)] p-3 last:border-0",
                e.isSelf ? "bg-[color-mix(in_srgb,var(--warning)_10%,transparent)]" : "",
              ].join(" ")}
            >
              <span className="tabular-nums w-8 text-center font-bold">{e.rank}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-sm)]">{e.username}{e.isSelf ? " (you)" : ""}</span>
              <Multiplier value={Number(e.bestMultiplier)} size="sm" />
              <Money value={e.totalPayout} size="sm" />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
