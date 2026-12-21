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
        <div
          className={`countdown-bar ${urgent ? "urgent" : ""}`}
          role="progressbar"
          aria-label={t("status.BETTING")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div style={{ width: `${progress * 100}%` }} />
        </div>
      )}
    </>
  );
}
