import { useMemo, useState } from "react";
import { Badge, Chip, EmptyState, Multiplier } from "@gp/ui";
import { formatCurrency, t } from "../../../i18n/index.js";

type Period = "day" | "month" | "year";

const WINDOW_MS: Record<Period, number> = {
  day: 86_400_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
};

export interface TopWinRow {
  username: string;
  /** Optional because the shared feed also carries losing bets. */
  payout?: string;
  multiplier?: string;
  at: number;
}

/**
 * Prompt 4 §9 — biggest cashes by period.
 *
 * The rows come from the same server-confirmed feed as the All Bets tab; no new
 * money figure is calculated here. `Number` is used only to sort and format a
 * value that the wallet already paid — never to derive a payout.
 */
export function TopWins({ wins }: { wins: TopWinRow[] }) {
  const [period, setPeriod] = useState<Period>("day");
  const rows = useMemo(() => {
    const since = Date.now() - WINDOW_MS[period];
    return [...wins]
      .filter((w) => w.at >= since && Number(w.payout ?? 0) > 0)
      .sort((a, b) => Number(b.payout ?? 0) - Number(a.payout ?? 0))
      .slice(0, 50);
  }, [wins, period]);

  return (
    <div className="flex flex-col" data-testid="top-wins">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] p-2">
        <div className="flex gap-2">
          {(["day", "month", "year"] as const).map((p) => (
            <Chip key={p} active={period === p} onClick={() => setPeriod(p)}>
              {t(`prompt4.period.${p}`)}
            </Chip>
          ))}
        </div>
        <Badge tone="neutral">{rows.length} {t("prompt4.winsCount")}</Badge>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon="✨" title={t("prompt4.noWins")} message={t("prompt4.noWinsHint")} />
      ) : (
        <ul className="flex max-h-64 flex-col divide-y divide-[var(--border)] overflow-y-auto">
          {rows.map((row, index) => (
            <li key={`${row.at}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="w-5 text-[var(--text-xs)] font-bold text-[var(--text-muted)]">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-muted)]">{row.username}</span>
              {row.multiplier ? <Multiplier value={Number(row.multiplier)} size="sm" /> : null}
              <span className="tabular-nums font-bold text-[var(--success)]">
                {formatCurrency(Number(row.payout ?? 0))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
