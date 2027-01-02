import { useMemo, useState } from "react";
import { useGameStore, type PendingRequest } from "../lib/store";
import { useT } from "../lib/use-t";
import { send, nextReqId } from "../lib/socket";
import { formatMoney, multiplierAt } from "../lib/multiplier";

/* ========================================================================
   BetPanel (Frontend Design Specification §7). Two panels = double bet.
   Each panel is independent: its own stake, auto cash-out target, and bet.
   Button state table (§7):
     Betting, no bet        → Bet (green)
     Betting, has bet       → Cancel (red)
     Flying, no bet         → Bet next round (grey, queues)
     Flying, has bet        → Cash Out with live win (amber)
     Crashed                → Disabled
   ======================================================================== */

function isPendingFor(
  pending: Record<string, PendingRequest>,
  panel: 1 | 2,
  kinds: PendingRequest["kind"][],
): boolean {
  return Object.values(pending).some((p) => p.panel === panel && kinds.includes(p.kind));
}

export function BetPanel({ panel }: { panel: 1 | 2 }) {
  const state = useGameStore((s) => s.state);
  const myBets = useGameStore((s) => s.myBets);
  const balance = useGameStore((s) => s.balance);
  const currency = useGameStore((s) => s.currency);
  const limits = useGameStore((s) => s.limits);
  const connected = useGameStore((s) => s.connected);
  const flightStart = useGameStore((s) => s.flightStart);
  const serverNow = useGameStore((s) => s.serverNow);
  const roundId = useGameStore((s) => s.roundId);
  const lastTick = useGameStore((s) => s.lastTick);
  const autoSessionActive = useGameStore((s) => s.autoSessions[panel]);
  const pending = useGameStore((s) => s.pending);
  const panelError = useGameStore((s) => s.panelErrors[panel]);
  const beginRequest = useGameStore((s) => s.beginRequest);
  const cancelPending = useGameStore((s) => s.cancelPending);
  const { t, locale } = useT();

  const [tab, setTab] = useState<"bet" | "auto">("bet");
  const [stake, setStake] = useState("100.00");
  const [autoCashoutOn, setAutoCashoutOn] = useState(false);
  const [autoCashout, setAutoCashout] = useState("");
  const [autoBetOn, setAutoBetOn] = useState(false);
  const [rounds, setRounds] = useState("10");
  const [stopBalanceBelow, setStopBalanceBelow] = useState("");
  const [stopWinAbove, setStopWinAbove] = useState("");
  const [stopLossLimit, setStopLossLimit] = useState("");

  const myBet = myBets.find((b) => b.panel === panel && b.status === "placed");
  const betBusy = isPendingFor(pending, panel, ["bet", "cancel_bet"]);
  const cashoutBusy = isPendingFor(pending, panel, ["cashout"]);
  const autoBusy = isPendingFor(pending, panel, ["auto_start", "auto_stop"]);

  const liveMult = useMemo(() => {
    if (state !== "FLYING" || !flightStart) return 1;
    return multiplierAt(serverNow() - flightStart);
    // lastTick intentionally invalidates the memo between server ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, flightStart, serverNow, lastTick]);

  const liveWin = myBet ? (Number(myBet.amount) * liveMult).toFixed(2) : null;

  const quick = [10, 50, 100, 500];

  const pushError = (message: string) => {
    useGameStore.getState().pushToast("error", message);
  };

  const adjust = (delta: number) => {
    const current = Number(stake);
    const base = Number.isFinite(current) ? current : Number(limits.minBet);
    const next = Math.max(Number(limits.minBet), base + delta);
    setStake(next.toFixed(2));
  };

  const validateStake = (): number | null => {
    const amount = Number(stake);
    if (!Number.isFinite(amount) || amount < Number(limits.minBet) || amount > Number(limits.maxBet)) {
      pushError(t("bet.stakeRange", { min: limits.minBet, max: limits.maxBet }));
      return null;
    }
    if (amount > Number(balance)) {
      pushError(t("bet.insufficient"));
      return null;
    }
    return amount;
  };

  const resolveAutoCashout = (): { ok: true; value?: string } | { ok: false } => {
    if (!autoCashoutOn) return { ok: true };
    const target = Number(autoCashout);
    if (!autoCashout.trim() || !Number.isFinite(target) || target <= 1) {
      pushError(t("bet.autoCashoutInvalid"));
      return { ok: false };
    }
    return { ok: true, value: target.toFixed(2) };
  };

  const parseOptionalRule = (raw: string): string | null | undefined => {
    if (!raw.trim()) return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n.toFixed(2);
  };

  const placeBet = () => {
    if (!connected || betBusy) return;
    const amount = validateStake();
    if (amount === null) return;
    const target = resolveAutoCashout();
    if (!target.ok) return;
    const reqId = nextReqId("bet");
    beginRequest(reqId, { kind: "bet", panel });
    const sent = send({
      t: "bet",
      reqId,
      panel,
      amount: amount.toFixed(2),
      roundId,
      ...(target.value ? { autoCashout: target.value } : {}),
    });
    if (!sent) {
      cancelPending(reqId);
      pushError(t("bet.disconnected"));
    }
  };

  const cashout = () => {
    if (!myBet || cashoutBusy) return;
    const reqId = nextReqId("co");
    beginRequest(reqId, { kind: "cashout", panel, betId: myBet.betId });
    const sent = send({ t: "cashout", reqId, betId: myBet.betId });
    if (!sent) {
      cancelPending(reqId);
      pushError(t("bet.disconnected"));
    }
  };

  const cancelBet = () => {
    if (!myBet || betBusy) return;
    const reqId = nextReqId("cx");
    beginRequest(reqId, { kind: "cancel_bet", panel, betId: myBet.betId });
    const sent = send({ t: "cancel_bet", reqId, betId: myBet.betId });
    if (!sent) {
      cancelPending(reqId);
      pushError(t("bet.disconnected"));
    }
  };

  const startAuto = () => {
    if (!connected || autoBusy) return;
    if (autoSessionActive) {
      pushError(t("bet.autoAlreadyActive"));
      return;
    }
    const amount = validateStake();
    if (amount === null) return;
    const target = resolveAutoCashout();
    if (!target.ok) return;

    const roundCount = Number(rounds);
    if (!Number.isInteger(roundCount) || roundCount < 1 || roundCount > 100000) {
      pushError(t("bet.autoRoundsInvalid"));
      return;
    }

    const balanceBelow = parseOptionalRule(stopBalanceBelow);
    const singleWinAbove = parseOptionalRule(stopWinAbove);
    const lossLimit = parseOptionalRule(stopLossLimit);
    if (balanceBelow === null || singleWinAbove === null || lossLimit === null) {
      pushError(t("bet.autoRuleInvalid"));
      return;
    }
    const stopRules: Record<string, string> = {};
    if (balanceBelow !== undefined) stopRules.balanceBelow = balanceBelow;
    if (singleWinAbove !== undefined) stopRules.singleWinAbove = singleWinAbove;
    if (lossLimit !== undefined) stopRules.lossLimit = lossLimit;

    const reqId = nextReqId("auto");
    beginRequest(reqId, { kind: "auto_start", panel });
    const sent = send({
      t: "auto_start",
      reqId,
      panel,
      amount: amount.toFixed(2),
      ...(target.value ? { autoCashout: target.value } : {}),
      rounds: roundCount,
      stopRules,
    });
    if (!sent) {
      cancelPending(reqId);
      pushError(t("bet.disconnected"));
    }
  };

  const stopAuto = () => {
    if (autoBusy) return;
    const reqId = nextReqId("autostop");
    beginRequest(reqId, { kind: "auto_stop", panel });
    const sent = send({ t: "auto_stop", reqId, panel });
    if (!sent) {
      cancelPending(reqId);
      pushError(t("bet.disconnected"));
    }
  };

  // ---- button state machine (§7) ----
  let button;
  if (!connected) {
    button = <button className="action-btn bet" disabled>{t("bet.disconnected")}</button>;
  } else if (state === "CRASHED") {
    button = <button className="action-btn queued" disabled>{t("bet.waiting")}</button>;
  } else if (state === "FLYING" && !myBet) {
    button = <button className="action-btn queued" disabled>{t("bet.nextRound")}</button>;
  } else if (state === "BETTING" && myBet) {
    button = (
      <button className="action-btn cancel" onClick={cancelBet} disabled={betBusy}>
        {t("bet.cancel")}
      </button>
    );
  } else if (state === "BETTING") {
    button = (
      <button className="action-btn bet" onClick={placeBet} disabled={betBusy}>
        {t("bet.place", { amount: Number(stake).toFixed(2) })}
      </button>
    );
  } else if (state === "FLYING" && myBet) {
    button = (
      <button className="action-btn cashout" onClick={cashout} disabled={cashoutBusy}>
        {t("bet.cashout", { amount: liveWin ? formatMoney(liveWin, currency, locale) : "" })}
      </button>
    );
  } else {
    button = <button className="action-btn queued" disabled>{t("bet.waiting")}</button>;
  }

  return (
    <section className="bet-panel" data-testid={`bet-panel-${panel}`}>
      <div className="bet-panel-head">
        <div className="bet-panel-tabs">
          <button
            className={`bet-panel-tab ${tab === "bet" ? "active" : ""}`}
            onClick={() => setTab("bet")}
          >
            {t("bet.tab.bet")}
          </button>
          <button
            className={`bet-panel-tab ${tab === "auto" ? "active" : ""}`}
            onClick={() => setTab("auto")}
          >
            {t("bet.tab.auto")}
          </button>
        </div>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {autoSessionActive && <span className="auto-active-badge">AUTO</span>}
          <span style={{ color: "var(--text-muted)", fontSize: 12 }}>#{panel}</span>
        </span>
      </div>

      <div className="stake-row">
        <button className="stake-step" onClick={() => adjust(-10)} aria-label={`-10 ${panel}`}>−</button>
        <input
          className="stake-input"
          value={stake}
          inputMode="decimal"
          onChange={(e) => setStake(e.target.value.replace(/[^\d.]/g, ""))}
          aria-label={t("bet.stakeAria", { panel })}
        />
        <button className="stake-step" onClick={() => adjust(10)} aria-label={`+10 ${panel}`}>+</button>
      </div>

      <div className="quick-amounts">
        {quick.map((q) => (
          <button key={q} onClick={() => setStake(q.toFixed(2))}>{q}</button>
        ))}
      </div>

      {tab === "auto" && (
        <div className="auto-settings">
          <div className="auto-row">
            <button
              type="button"
              role="switch"
              aria-checked={autoCashoutOn}
              className={`toggle ${autoCashoutOn ? "on" : ""}`}
              onClick={() => setAutoCashoutOn((v) => !v)}
              aria-label={t("bet.autoCashoutAt")}
            />
            <label htmlFor={`auto-cashout-${panel}`}>{t("bet.autoCashoutAt")}</label>
            <input
              id={`auto-cashout-${panel}`}
              className="auto-input"
              placeholder="2.00"
              value={autoCashout}
              inputMode="decimal"
              onChange={(e) => setAutoCashout(e.target.value.replace(/[^\d.]/g, ""))}
              aria-label={t("bet.autoTargetAria", { panel })}
            />
            <span>x</span>
          </div>

          <div className="auto-row">
            <button
              type="button"
              role="switch"
              aria-checked={autoSessionActive || autoBetOn}
              className={`toggle ${autoSessionActive || autoBetOn ? "on" : ""}`}
              onClick={() => {
                if (autoSessionActive) stopAuto();
                else setAutoBetOn((v) => !v);
              }}
              disabled={autoBusy}
              aria-label={t("bet.autoBet")}
            />
            <span>{t("bet.autoBet")}</span>
          </div>

          {autoSessionActive ? (
            <div className="auto-active-box">
              <span className="auto-active-text">{t("bet.autoActive", { panel })}</span>
              <button
                type="button"
                className="auto-stop-btn"
                onClick={stopAuto}
                disabled={!connected || autoBusy}
              >
                {t("bet.stopAuto")}
              </button>
            </div>
          ) : (
            autoBetOn && (
              <div className="auto-bet-fields">
                <label className="auto-field" htmlFor={`auto-rounds-${panel}`}>
                  <span>{t("bet.autoRounds")}</span>
                  <input
                    id={`auto-rounds-${panel}`}
                    className="auto-input auto-input-wide"
                    value={rounds}
                    inputMode="numeric"
                    onChange={(e) => setRounds(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </label>
                <label className="auto-field" htmlFor={`auto-balance-${panel}`}>
                  <span>{t("bet.balanceBelow")}</span>
                  <input
                    id={`auto-balance-${panel}`}
                    className="auto-input auto-input-wide"
                    placeholder="optional"
                    value={stopBalanceBelow}
                    inputMode="decimal"
                    onChange={(e) => setStopBalanceBelow(e.target.value.replace(/[^\d.]/g, ""))}
                  />
                </label>
                <label className="auto-field" htmlFor={`auto-win-${panel}`}>
                  <span>{t("bet.singleWinAbove")}</span>
                  <input
                    id={`auto-win-${panel}`}
                    className="auto-input auto-input-wide"
                    placeholder="optional"
                    value={stopWinAbove}
                    inputMode="decimal"
                    onChange={(e) => setStopWinAbove(e.target.value.replace(/[^\d.]/g, ""))}
                  />
                </label>
                <label className="auto-field" htmlFor={`auto-loss-${panel}`}>
                  <span>{t("bet.lossLimit")}</span>
                  <input
                    id={`auto-loss-${panel}`}
                    className="auto-input auto-input-wide"
                    placeholder="optional"
                    value={stopLossLimit}
                    inputMode="decimal"
                    onChange={(e) => setStopLossLimit(e.target.value.replace(/[^\d.]/g, ""))}
                  />
                </label>
                <button
                  type="button"
                  className="action-btn auto-start"
                  onClick={startAuto}
                  disabled={!connected || autoBusy}
                >
                  {t("bet.startAuto")}
                </button>
              </div>
            )
          )}
        </div>
      )}

      {state === "FLYING" && !myBet && (
        <div style={{ fontSize: 12, color: "var(--text-muted)", textAlign: "center" }}>
          Wait for the next round to place a bet.
        </div>
      )}

      {panelError && (
        <div className="bet-error" role="alert">
          {panelError}
        </div>
      )}

      {button}
    </section>
  );
}
