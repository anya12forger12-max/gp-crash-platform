import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";
import { multBand } from "../lib/multiplier";

/** Horizontal strip of recent crash multipliers (§8). Newest first. */
export function HistoryStrip() {
  const history = useGameStore((s) => s.history);
  const { t } = useT();
  return (
    <div className="history-strip" data-testid="history-strip">
      {history.length === 0 && (
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{t("history.empty")}</span>
      )}
      {history.map((m, i) => (
        <span key={`${i}-${m}`} className={`history-chip ${multBand(m)}`}>
          {Number(m).toFixed(2)}x
        </span>
      ))}
    </div>
  );
}
