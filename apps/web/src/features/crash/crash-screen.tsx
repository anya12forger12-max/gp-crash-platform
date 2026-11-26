import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useBetting } from "../../realtime/RealtimeProvider.js";
import { newIdempotencyKey, realtimeSocket } from "../../realtime/socket.js";
import { useDispatch, useSelector } from "react-redux";
import { Badge, Multiplier } from "@gp/ui";
import { ChatPanel } from "../chat/chat-panel.js";
import { CrashRenderer } from "./canvas.js";
import type { AppDispatch, RootState } from "../../app/store.js";
import { balanceUpdated, roundSnapshot } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { hapticNotification } from "../../lib/native-bridge.js";
import { t } from "../../i18n/index.js";
import {
  BetPanel,
  BetsFeed,
  FairnessDialog,
  HistoryStrip,
  newBetPanelState,
  RoundStatus,
  RulesDialog,
  SoundToggle,
  type BetPanelState,
  type FeedRow,
  type FeedTab,
} from "./components/index.js";
import { isCashoutShortcut, uiPhase } from "./prompt4.js";
import { playCue } from "./sound.js";

type PanelIndex = 0 | 1;

/**
 * Turn a server refusal into a message the player can act on.
 *
 * The responsible-gambling refusals are controls working, not ordinary errors.
 * The server's reason is preferred when present; only the fallback wording
 * lives here, translated like every other visible string.
 */
function refusalMessage(reason: string | undefined, code: string | undefined): string {
  switch (code) {
    case "SELF_EXCLUDED":
      // Always name the control that caused this: a bare server reason is not
      // enough for a player who needs to know where to change it.
      return t("prompt4.refusal.selfExcluded");
    case "COOLING_OFF":
      return t("prompt4.refusal.coolingOff");
    case "AGE_UNVERIFIED":
      return t("prompt4.refusal.ageUnverified");
    case "DEPOSIT_LIMIT_REACHED":
    case "DEPOSIT_LIMIT_EXCEEDED":
      return t("prompt4.refusal.depositLimit");
    case "LOSS_LIMIT_REACHED":
      return t("prompt4.refusal.lossLimit");
    case "SESSION_LIMIT_REACHED":
      return t("prompt4.refusal.sessionLimit");
    case "INSUFFICIENT_FUNDS":
      return t("prompt4.refusal.insufficientFunds");
    default:
      return reason ?? t("prompt4.refusal.default");
  }
}

export function CrashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recent = useSelector((s: RootState) => s.session.recentCrashPoints);
  const feed = useSelector((s: RootState) => s.feed);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CrashRenderer | null>(null);
  const [tab, setTab] = useState<FeedTab>("all");
  const [rulesOpen, setRulesOpen] = useState(false);
  const [fairnessOpen, setFairnessOpen] = useState(false);

  /**
   * Prompt 4 §3/§7 — two independent panels. Both use the same acked `placeBet`
   * API; the server remains the only authority on stakes, cash-outs and the
   * combined per-round limit. The UI never computes a payout.
   */
  const [panels, setPanels] = useState<[BetPanelState, BetPanelState]>([
    newBetPanelState("10"),
    newBetPanelState("50"),
  ]);
  const [settled, setSettled] = useState<{ payout: string; betId: string } | null>(null);
  const betting = useBetting();
  const queueFiring = useRef<Set<number>>(new Set());

  function patchPanel(index: PanelIndex, patch: Partial<BetPanelState>): void {
    setPanels((prev) => prev.map((panel, i) => (i === index ? { ...panel, ...patch } : panel)) as [BetPanelState, BetPanelState]);
  }

  // mount the Pixi stage once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new CrashRenderer();
    rendererRef.current = renderer;
    let disposed = false;
    void renderer.mount(canvas).then(() => {
      if (disposed) {
        renderer.destroy();
        return;
      }
      renderer.onFrame(() => {
        const state = crashRef.current;
        elapsedRef.current =
          state.status === "running" && state.startedAt ? (Date.now() - state.startedAt) / 1000 : 0;
        renderer.draw({
          phase: state.status,
          multiplier: state.multiplier,
          crashPoint: state.crashPoint ?? null,
          nextRoundIn: state.nextRoundIn,
          seedHash: state.serverSeedHash,
          elapsed: elapsedRef.current,
        });
        renderer.tickEffects(performance.now());
      });
    });
    return () => {
      disposed = true;
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  // a ref keeps the ticker fresh without resubscribing every server tick
  const crashRef = useRef(crash);
  crashRef.current = crash;
  const elapsedRef = useRef(0);

  // load authoritative balance + round on mount; sockets keep them current later
  useEffect(() => {
    let stop = false;
    void endpoints.balance()
      .then((b) => {
        if (!stop) dispatch(balanceUpdated(b.balance));
      })
      .catch(() => {
        // offline or gateway down: the socket will supply the next balance
      });
    const pull = async () => {
      try {
        const snap = await endpoints.crashCurrent();
        if (stop) return;
        const state = snap.state;
        const crashPoint = state.crashPoint != null ? Number(state.crashPoint) : undefined;
        dispatch(
          roundSnapshot({
            roundId: state.roundId,
            status: state.status as "waiting" | "running" | "crashed",
            startedAt: state.startsAt ? Date.parse(state.startsAt) : null,
            crashPoint,
            serverSeedHash: state.serverSeedHash,
            nextRoundIn: undefined,
            multiplier: crashPoint ?? 1,
          }),
        );
      } catch {
        // keep the last known state; the ticker never invents a result
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [dispatch]);

  /**
   * A payout is displayed only from `bet:cashed_out`, which carries the amount
   * the wallet actually paid. The bet id selects the panel, so a cash-out on
   * panel two never clears panel one's stake.
   */
  useEffect(() => {
    const socket = realtimeSocket();
    if (!socket) return;
    const onCashed = (payload: { betId: string; payout: string; balance: string }) => {
      setPanels((prev) => prev.map((panel) =>
        panel.openBet?.betId === payload.betId ? { ...panel, openBet: null } : panel,
      ) as [BetPanelState, BetPanelState]);
      setSettled({ betId: payload.betId, payout: payload.payout });
      dispatch(balanceUpdated(payload.balance));
      void hapticNotification("success");
      rendererRef.current?.cashout(
        payload.payout,
        crashRef.current.multiplier,
        elapsedRef.current,
        Math.max(6, elapsedRef.current),
      );
      playCue("cashout");
    };
    const onRejected = () => {
      setPanels((prev) => prev.map((panel) => ({
        ...panel,
        openBet: null,
        queued: false,
      })) as [BetPanelState, BetPanelState]);
    };
    socket.on("bet:cashed_out", onCashed);
    socket.on("bet:rejected", onRejected);
    return () => {
      socket.off("bet:cashed_out", onCashed);
      socket.off("bet:rejected", onRejected);
    };
  }, [dispatch]);

  // no per-bet loss frame exists: round:crash is the sole signal that a stake lost
  useEffect(() => {
    if (crash.status === "crashed") {
      setPanels((prev) => prev.map((panel) =>
        panel.openBet?.roundId === crash.roundId ? { ...panel, openBet: null } : panel,
      ) as [BetPanelState, BetPanelState]);
    }
  }, [crash.status, crash.roundId]);

  // Prompt 4 §14: cues follow the server's status, never a local guess
  const previousStatus = useRef(crash.status);
  useEffect(() => {
    const before = previousStatus.current;
    if (before !== crash.status) {
      if (crash.status === "running") playCue("round");
      if (crash.status === "crashed") playCue("crash");
      previousStatus.current = crash.status;
    }
  }, [crash.status]);

  /** Place one panel's stake. Every figure sent is the exact string the player typed. */
  async function placePanel(index: PanelIndex): Promise<void> {
    const panel = panels[index];
    patchPanel(index, { placing: true, error: null });
    setSettled(null);
    const roundId = crash.roundId;
    if (!roundId) {
      patchPanel(index, { placing: false, error: t("prompt4.noRound") });
      return;
    }
    const result = await betting.placeBet({
      roundId,
      amount: panel.amount.trim(),
      ...(panel.autoCashout && panel.autoAt.trim() ? { autoCashout: panel.autoAt.trim() } : {}),
      idempotencyKey: newIdempotencyKey(),
    });
    if (result.ok) {
      patchPanel(index, {
        placing: false,
        openBet: { betId: result.betId, amount: panel.amount.trim(), roundId },
        queued: false,
      });
      playCue("bet");
      return;
    }
    patchPanel(index, {
      placing: false,
      openBet: null,
      queued: false,
      error: refusalMessage(result.reason, result.code),
    });
  }

  async function cancelPanel(index: PanelIndex): Promise<void> {
    const panel = panels[index];
    if (!panel.openBet) return;
    patchPanel(index, { cancelling: true });
    const result = await betting.cancel(panel.openBet.betId);
    patchPanel(index, { cancelling: false });
    if (result.ok) patchPanel(index, { openBet: null, queued: false });
    else patchPanel(index, { error: refusalMessage(result.reason, undefined) });
  }

  async function cashoutPanel(index: PanelIndex): Promise<void> {
    const panel = panels[index];
    if (!panel.openBet) return;
    const result = await betting.cashout(panel.openBet.betId);
    if (!result.ok) {
      patchPanel(index, { error: refusalMessage(result.reason ?? t("prompt4.cashoutRefused"), undefined) });
    }
  }

  function toggleQueue(index: PanelIndex): void {
    const queued = panels[index].queued;
    patchPanel(index, { queued: !queued, error: null });
  }

  // fire queued "bet next round" intents once the server opens the next window
  const waiting = crash.status === "waiting";
  useEffect(() => {
    if (!waiting || !crash.roundId) return;
    panels.forEach((panel, index) => {
      if (!panel.queued || panel.openBet || panel.placing || queueFiring.current.has(index)) return;
      queueFiring.current.add(index);
      void placePanel(index as PanelIndex).finally(() => queueFiring.current.delete(index));
    });
    // placePanel reads the current panel state; the guard above makes it one-shot
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, crash.roundId, panels]);

  /** Prompt 4 §15: `C` cashes out, but never while typing in a text field. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isCashoutShortcut(event)) return;
      const index = panels.findIndex((panel) => panel.openBet && crash.status === "running");
      if (index < 0) return;
      event.preventDefault();
      void cashoutPanel(index as PanelIndex);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panels, crash.status, betting]);

  const phase = uiPhase({
    status: crash.status,
    roundId: crash.roundId,
    connected: betting.connected,
  });

  const rows = useMemo<FeedRow[]>(() => {
    if (tab === "wins") {
      return feed.wins.map((w, idx) => ({
        key: `w${idx}-${w.at}`, username: w.username, amount: w.amount,
        multiplier: w.multiplier, payout: w.payout,
      }));
    }
    if (tab === "mine") {
      return feed.mine.map((b) => ({ key: b.betId, username: "you", amount: b.amount }));
    }
    return feed.all.map((a, idx) => ({
      key: `a${idx}-${a.at}-${a.username}`, username: a.username, amount: a.amount,
      multiplier: a.multiplier, payout: a.payout,
    }));
  }, [tab, feed.all, feed.wins, feed.mine]);

  const openBadges = panels.flatMap((panel, index) =>
    panel.openBet ? [`${index === 0 ? t("prompt4.panelOne") : t("prompt4.panelTwo")}: ${panel.openBet.amount}`] : [],
  );

  return (
    <div className="mx-auto grid w-full max-w-[1400px] grid-cols-1 gap-3 p-3 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)]">
      {/* Prompt 4 §3: one column on phones, feed beside the game at >=1024px. */}
      <div className="order-2 min-h-0 lg:order-1">
        <BetsFeed
          tab={tab}
          onTab={setTab}
          rows={rows}
          wins={feed.wins}
          chat={<ChatPanel />}
          disconnected={feed.status === "disconnected"}
          mine={tab === "mine"}
        />
      </div>

      <div className="order-1 flex min-w-0 flex-col gap-3 lg:order-2">
        <HistoryStrip
          values={recent}
          seedHash={crash.serverSeedHash}
          onVerify={() => navigate("/fairness")}
        />

        <div className="relative overflow-hidden rounded-[var(--radius-lg)] border border-[var(--hairline)] bg-[var(--surface)] shadow-md" style={{ height: "42vh", minHeight: 220 }}>
          <canvas ref={canvasRef} className="block h-full w-full" />
          <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[var(--primary)] opacity-20 blur-3xl" />
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
            <RoundStatus phase={phase} roundId={crash.roundId} />
            <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                aria-label={t("prompt4.rulesTitle")}
                data-testid="rules-button"
                onClick={() => setRulesOpen(true)}
                className="glass grid min-h-11 min-w-11 place-items-center rounded-[var(--radius-input)] text-[var(--text-base)]"
              >
                📖
              </button>
              <button
                type="button"
                aria-label={t("prompt4.fairnessTitle")}
                data-testid="fairness-button"
                onClick={() => setFairnessOpen(true)}
                className="glass grid min-h-11 min-w-11 place-items-center rounded-[var(--radius-input)] text-[var(--text-base)]"
              >
                🔍
              </button>
              <SoundToggle />
              {openBadges.length ? (
                <Badge tone="success">🎉 {t("prompt4.stakePlaced")}: {openBadges.join(" · ")}</Badge>
              ) : null}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-[color-mix(in_srgb,var(--bg)_85%,transparent)] to-transparent p-3 pt-10">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--text-muted)]">
                {crash.status === "crashed" ? t("prompt4.crashedAt") : t("prompt4.multiplier")}
              </p>
              <Multiplier value={crash.multiplier} crashed={crash.status === "crashed"} size="md" />
            </div>
            <p className="text-right text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {crash.status === "running"
                ? t("prompt4.cashoutHint")
                : crash.status === "crashed"
                  ? t("prompt4.nextSoon")
                  : t("prompt4.placeHint")}
            </p>
          </div>
        </div>

        {settled ? (
          <p role="status" data-testid="settled" className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] bg-[color-mix(in_srgb,var(--success)_14%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--success)]">
            {t("prompt4.cashedOut")} {settled.payout}
          </p>
        ) : null}
        {!betting.connected ? (
          <p className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] p-3 text-[var(--text-sm)] text-[var(--warning)]" data-testid="offline">
            {t("prompt4.offline")}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {([0, 1] as const).map((index) => (
            <BetPanel
              key={index}
              index={index}
              panel={panels[index]}
              phase={phase}
              multiplier={crash.multiplier}
              connected={betting.connected}
              onPatch={(patch) => patchPanel(index, patch)}
              onPlace={() => void placePanel(index)}
              onCancel={() => void cancelPanel(index)}
              onCashout={() => void cashoutPanel(index)}
              onToggleQueue={() => toggleQueue(index)}
            />
          ))}
        </div>
      </div>

      <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />
      <FairnessDialog
        open={fairnessOpen}
        onClose={() => setFairnessOpen(false)}
        publishedHash={crash.serverSeedHash}
      />
    </div>
  );
}
