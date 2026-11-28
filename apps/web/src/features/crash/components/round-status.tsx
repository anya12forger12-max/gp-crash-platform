import { Badge } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import type { UiPhase } from "../prompt4.js";

const LABELS: Record<UiPhase, () => string> = {
  WAITING: () => t("crash.waiting"),
  BETTING: () => t("prompt4.betting"),
  FLYING: () => t("crash.live"),
  CRASHED: () => t("crash.crashed"),
  SETTLING: () => t("prompt4.settling"),
  RECONNECTING: () => t("prompt4.reconnecting"),
};

function tone(phase: UiPhase): "neutral" | "live" | "danger" | "warning" | "success" {
  switch (phase) {
    case "FLYING": return "live";
    case "CRASHED": return "danger";
    case "RECONNECTING": return "warning";
    case "BETTING": return "success";
    default: return "neutral";
  }
}

/**
 * Prompt 4 §5/§15 — one accessible label for the round phase.
 *
 * Only the phase is announced. The multiplier is deliberately excluded from the
 * live region: announcing every tick would make the screen unusable with a
 * screen reader. Cash-out results are announced separately by the toast.
 */
export function RoundStatus({ phase, roundId }: { phase: UiPhase; roundId: string }) {
  const label = LABELS[phase]();
  return (
    <div className="flex items-center gap-2" data-testid="round-status">
      <Badge tone={tone(phase)} pulse={phase === "FLYING"}>
        {label}
      </Badge>
      <span className="glass rounded-[var(--radius-chip)] px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {roundId ? roundId.slice(0, 8) : "—"}
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        Round {roundId || "pending"}: {label}
      </span>
    </div>
  );
}
