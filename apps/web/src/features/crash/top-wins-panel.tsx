import { useEffect, useState } from "react";
import { Chip, EmptyState, ErrorState, Money, Multiplier, Skeleton, TimeAgo } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type Period = "day" | "month" | "year";
type Win = { username: string; amount: string; multiplier: string; win: string; settledAt: string };

const PERIODS: ReadonlyArray<{ value: Period; label: string }> = [
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

/** The legacy Top tab: an anonymised feed of the biggest single payouts. */
export function TopWinsPanel() {
  const [period, setPeriod] = useState<Period>("day");
  const [rows, setRows] = useState<Win[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setRows(null);
    setError(null);
    endpoints.topWins(period)
      .then((answer) => {
        if (live) setRows(answer.entries);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : "Could not load top wins");
      });
    return () => {
      live = false;
    };
  }, [period, reload]);

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="top-wins-panel">
      <div className="flex gap-2" role="group" aria-label="Top wins period">
        {PERIODS.map(({ value, label }) => (
          <Chip
            key={value}
            active={period === value}
            onClick={() => setPeriod(value)}
            className="flex-1"
            data-testid={`top-wins-${value}`}
          >
            {label}
          </Chip>
        ))}
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !rows ? (
        <div className="flex flex-col gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState icon="🏆" title="No wins yet" message="Settled wins will appear here." />
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--border)]" data-testid="top-wins-list">
          {rows.map((row, index) => (
            // Timestamps are second-precision and handles are masked, so two
            // identical wins in the same second need the row index as a tie-break.
            <li key={`${row.settledAt}-${row.username}-${row.win}-${index}`} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[var(--text-sm)]">{row.username}</span>
              <Multiplier value={Number(row.multiplier)} size="sm" />
              <Money value={row.win} size="sm" />
              <span className="w-16 text-right text-[var(--text-xs)] text-[var(--text-muted)]">
                <TimeAgo at={row.settledAt} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
