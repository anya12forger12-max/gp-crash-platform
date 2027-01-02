import { useEffect, useState } from "react";
import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";

export function RoundStatus() {
  const state = useGameStore((s) => s.state);
  const bettingEndsAt = useGameStore((s) => s.bettingEndsAt);
  const bettingWindowMs = useGameStore((s) => s.limits.bettingWindowMs);
  const serverNow = useGameStore((s) => s.serverNow);
  const [now, setNow] = useState(() => serverNow());
  const { t } = useT();

  useEffect(() => {
    if (state !== "BETTING") return;
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), 100);
    return () => clearInterval(timer);
  }, [state, bettingEndsAt, serverNow]);

  const cls =
    state === "BETTING" ? "betting" :
    state === "FLYING" ? "flying" :
    state === "CRASHED" ? "crashed" : "waiting";

  const duration = Math.max(1, bettingWindowMs || 5000);
  const remaining = state === "BETTING" && bettingEndsAt > 0 ? Math.max(0, bettingEndsAt - now) : 0;
  const progress = state === "BETTING" && bettingEndsAt > 0 ? Math.min(1, remaining / duration) : 0;
  const urgent = state === "BETTING" && remaining <= 3000;

  const label = t(`status.${state}` as "status.WAITING");

  return (
    <>
      <div className={`round-badge ${cls}`} role="status" aria-live="polite">
        <span className="dot" />
        {label}
      </div>
      {state === "BETTING" && (
        <div style={{ position: "absolute", left: 12, right: 12, bottom: 10, display: "flex", alignItems: "center", gap: 10, zIndex: 3 }}>
          <div
            className={`countdown-bar ${urgent ? "urgent" : ""}`}
            role="progressbar"
            aria-label={t("status.BETTING")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            style={{ position: "static", flex: 1 }}
          >
            <div style={{ width: `${progress * 100}%` }} />
          </div>
          <span style={{ fontSize: 12, fontWeight: 700, color: urgent ? "var(--crash)" : "var(--text-muted)", minWidth: 42, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
            {(remaining / 1000).toFixed(1)}s
          </span>
        </div>
      )}
    </>
  );
}
