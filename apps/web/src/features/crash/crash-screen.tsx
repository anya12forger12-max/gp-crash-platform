import { useEffect, useMemo, useRef, useState } from "react";
import { useBetting } from "../../realtime/RealtimeProvider.js";
import { realtimeSocket } from "../../realtime/socket.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { useDispatch, useSelector } from "react-redux";
import { Button, AmountInput, Card, Multiplier, Badge, Chip, EmptyState, InlineMessage, Switch } from "@gp/ui";
import { ChatPanel } from "../chat/chat-panel.js";
import { CrashRenderer } from "./canvas.js";
import { RulesDialog } from "../rules/rules-dialog.js";
import { RoundDetailSheet } from "./round-detail-sheet.js";
import type { RootState, AppDispatch, RecentRound } from "../../app/store.js";
import { balanceUpdated, roundSnapshot } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

/** One rendered feed row. `username` is already a server-side pseudonym. */
interface FeedRow {
  key: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
}

/**
 * Turn a server refusal into something a player can act on.
 *
 * The responsible-gambling refusals are not errors in the usual sense -- they are the
 * controls working. Before these controls were reachable at all, a player who hit one
 * would have seen whatever generic message the transport produced, with no way to tell
 * that the right thing had happened to them.
 *
 * The reason text from the server is preferred whenever it exists, because the service
 * is the authority on why a bet was refused and duplicating that wording here would be
 * a second place for it to drift.
 */
function refusalMessage(reason: string | undefined, code: string | undefined): string {
  switch (code) {
    case "SELF_EXCLUDED":
      return "You are self-excluded, so betting is refused. This is what the Play Responsibly control does.";
    case "COOLING_OFF":
      return reason ?? "A cooling-off period is in effect, so betting is refused for now.";
    case "AGE_UNVERIFIED":
      return "Your age has not been verified, so betting is refused.";
    case "DEPOSIT_LIMIT_REACHED":
    case "DEPOSIT_LIMIT_EXCEEDED":
      return "This stake would take you past your deposit limit. Lower the amount, or change the limit under Play Responsibly.";
    case "LOSS_LIMIT_REACHED":
      return "This stake would take you past your loss limit. Lower the amount, or change the limit under Play Responsibly.";
    case "SESSION_LIMIT_REACHED":
      return "Your session limit for this sitting has been reached.";
    case "INSUFFICIENT_FUNDS":
      return reason ?? "Not enough balance for that stake.";
    default:
      return reason ?? "the bet was refused";
  }
}

export function CrashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recentRounds = useSelector((s: RootState) => s.session.recentRounds);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CrashRenderer | null>(null);
  const [tab, setTab] = useState<"all" | "wins" | "mine" | "chat">("all");
  const feed = useSelector((s: RootState) => s.feed);
  const feedStatus = feed.status;

  // the three tabs are three views of the same live stream, normalised to one
  // row shape so the renderer does not need per-tab field handling
  const rows = useMemo<FeedRow[]>(() => {
    if (tab === "wins") {
      return feed.wins.map((w, idx) => ({ key: `w${idx}-${w.at}`, username: w.username, amount: w.amount, multiplier: w.multiplier, payout: w.payout }));
    }
    if (tab === "mine") {
      return feed.mine.map((b) => ({ key: b.betId, username: "you", amount: b.amount }));
    }
    return feed.all.map((a, idx) => ({
      key: `a${idx}-${a.at}-${a.username}`,
      username: a.username,
      amount: a.amount,
      multiplier: a.multiplier,
      payout: a.payout,
    }));
  }, [tab, feed.all, feed.wins, feed.mine]);
  const [amount, setAmount] = useState("10");
  const [autoCashout, setAutoCashout] = useState(false);
  const [autoAt, setAutoAt] = useState("2.00");
  const [autoAtError, setAutoAtError] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [detailRound, setDetailRound] = useState<RecentRound | null>(null);

  /**
   * The player's own open bet.
   *
   * This used to be a `string | null` holding a fake multiplier, set by a button that
   * called no API, and cashing out computed a payout as `amount * (elapsed + 1)` and
   * painted it on the canvas. So the screen displayed money the server had never
   * computed and the wallet had never paid -- and it did that arithmetic in floating
   * point, which the project's own rules forbid for money ("decimal.js, never JS
   * floats").
   *
   * Now every figure shown to the player comes from the server: the accepted amount,
   * the payout, and the balance that follows each. Nothing here computes money.
   */
  const [openBet, setOpenBet] = useState<{ betId: string; amount: string; roundId: string } | null>(null);
  const [placing, setPlacing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cashingOut, setCashingOut] = useState(false);
  // Ref guard rather than state alone: two taps in the same event loop would
  // both see a stale `cashingOut` value and send duplicate cash-out requests.
  const cashingOutRef = useRef(false);
  const [betError, setBetError] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ payout: string; betId: string } | null>(null);
  /**
   * Screen-reader announcements, deliberately not bound to the ticker. The PDF
   * asks for round state, cash-out results and errors -- not a spoken multiplier
   * sixty times a second. `lastRoundAnnouncement` also stops the 2s REST poll
   * from re-reading the same state transition.
   */
  const [announcement, setAnnouncement] = useState("");
  const lastRoundAnnouncement = useRef("");
  /** WebGL can fail to initialise on locked-down/headless devices; keep the game usable. */
  const [canvasFailed, setCanvasFailed] = useState(false);
  /** "Bet next round" while running queues an intent fired on the next WAITING. */
  const [queued, setQueued] = useState(false);
  const betting = useBetting();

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
        // client mirrors the server's elapsed time; it never invents the outcome,
        // so the drawn multiplier is capped at what the server last confirmed --
        // extrapolating ahead would show players a value they cannot cash out at.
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
    }).catch(() => {
      // Pixi can reject shader compilation on software-rendered WebGL. Rounds,
      // betting and history are server-driven, so only the animation is lost.
      if (!disposed) setCanvasFailed(true);
    });
    return () => {
      disposed = true;
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  // keep a ref so the ticker always sees fresh state without re-subscribing
  const crashRef = useRef(crash);
  crashRef.current = crash;
  const elapsedRef = useRef(0);

  // Announce transitions, never ticks: `multiplier` is intentionally absent from
  // the dependency list. The 2s poll repeats the same state, so the ref key stops
  // a screen reader from hearing "round started" again on every poll.
  useEffect(() => {
    const key = `${crash.roundId ?? ""}:${crash.status}:${crash.crashPoint ?? ""}`;
    if (lastRoundAnnouncement.current === key) return;
    lastRoundAnnouncement.current = key;
    if (crash.status === "waiting" && crash.roundId) {
      setAnnouncement(`Betting is open for round ${crash.roundId}.`);
    } else if (crash.status === "running" && crash.roundId) {
      setAnnouncement(`Round ${crash.roundId} has started. Cash out before it crashes.`);
    } else if (crash.status === "crashed") {
      const point = crash.crashPoint != null ? `${crash.crashPoint.toFixed(2)}×` : "an unknown multiplier";
      setAnnouncement(`Round ${crash.roundId ?? ""} crashed at ${point}.`);
    }
  }, [crash.status, crash.roundId, crash.crashPoint]);

  // The payout is a server acknowledgement, never a local calculation, and it is
  // the result the player most needs to hear without watching the canvas.
  useEffect(() => {
    if (settled) setAnnouncement(`Cash out confirmed. The server paid ${settled.payout}.`);
  }, [settled]);

  useEffect(() => {
    if (betError) setAnnouncement(`Bet error: ${betError}`);
  }, [betError]);

  useEffect(() => {
    if (autoAtError) setAnnouncement(`Input error: ${autoAtError}`);
  }, [autoAtError]);

  // poll the current round so the screen is correct even before the socket lands
  useEffect(() => {
    let stop = false;
    /**
     * A deep link or reload lands here before the socket has delivered any
     * balance event, so the header used to read 0₹ while the wallet actually
     * held funds. Load the authoritative REST balance once on mount; later
     * updates still arrive from the socket and remain authoritative.
     */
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
        // the service answers `{ state }`, and the crash point is a decimal
        // *string* ("2.03") -- read as an object it was undefined, and read as a
        // number it was a string, so the ticker multiplied by "2.03"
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
        // offline or gateway down: keep the last known state, the ticker keeps animating
      }
    };
    void pull();
    const t = setInterval(pull, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [dispatch]);

  /**
   * The server's outcomes, not local optimism.
   *
   * `bet:cashed_out` carries the payout the wallet actually paid, so that string is
   * displayed verbatim. Nothing in this file multiplies an amount by a multiplier to
   * show a result.
   */
  // The provider owns the socket; subscribe through it so a socket replacement
  // reattaches these listeners for us. The fallback keeps older providers and
  // tests working, keyed on the exposed connection identity.
  const subscribeOutcomes = betting.subscribeOutcomes;
  const connectionId = betting.connectionId;
  useEffect(() => {
    const onCashed = (payload: { betId: string; payout: string; balance: string }) => {
      setSettled({ betId: payload.betId, payout: payload.payout });
      setOpenBet(null);
      dispatch(balanceUpdated(payload.balance));
    };
    const onRejected = () => {
      setOpenBet(null);
    };
    if (subscribeOutcomes) {
      return subscribeOutcomes({ onCashedOut: onCashed, onRejected });
    }
    const socket = realtimeSocket();
    if (!socket) return;
    socket.on("bet:cashed_out", onCashed);
    socket.on("bet:rejected", onRejected);
    return () => {
      socket.off("bet:cashed_out", onCashed);
      socket.off("bet:rejected", onRejected);
    };
  }, [dispatch, subscribeOutcomes, connectionId]);

  /**
   * A bet still open when its round crashes has lost.
   *
   * The event contract has no per-bet loss frame -- only `round:crash` -- so this
   * is the sole signal. Without it the stale `openBet` survived the round: the
   * UI stayed on "Cancel bet" (or "Cash out this bet"), the queued-bet effect's
   * `!openBet` guard never passed, and a single loss ended betting for the
   * session until a reload. Reproduced on the Android emulator.
   */
  useEffect(() => {
    if (crash.status === "crashed" && openBet?.roundId === crash.roundId) {
      setOpenBet(null);
    }
  }, [crash.status, crash.roundId, openBet]);

  const running = crash.status === "running";
  const waiting = crash.status === "waiting";
  const canBetNow = (running || waiting) && !openBet && !placing && betting.connected;

  async function cancelBet(): Promise<void> {
    if (!openBet) return;
    setCancelling(true);
    const result = await betting.cancel(openBet.betId);
    setCancelling(false);
    if (result.ok) {
      setOpenBet(null);
      setSettled(null);
    } else {
      setBetError(refusalMessage(result.reason ?? "cancel was refused", undefined));
    }
  }

  // Fire a queued "bet next round" when the next WAITING window opens.
  useEffect(() => {
    if (queued && waiting && crash.roundId && !openBet && !placing) {
      setQueued(false);
      void (async () => {
        setPlacing(true);
        const roundId = crash.roundId;
        const result = await betting.placeBet({
          roundId, amount: amount.trim(),
          ...(autoCashout && autoAt.trim() ? { autoCashout: autoAt.trim() } : {}),
          idempotencyKey: newIdempotencyKey(),
        });
        setPlacing(false);
        if (result.ok) setOpenBet({ betId: result.betId, amount: amount.trim(), roundId });
        else setBetError(refusalMessage(result.reason, result.code));
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, waiting]);

  /**
   * Place a real bet.
   *
   * The amount is sent as the exact string the player typed rather than through
   * `Number(...)`, and an idempotency key is minted per attempt so a double-tap or a
   * reconnect-retry cannot become two bets. The button's outcome is decided entirely
   * by the server's acknowledgement: on a rejection the reason and code are shown
   * rather than a local guess, and a timeout says the bet was *not confirmed* rather
   * than pretending it went through.
   */
  async function place(): Promise<void> {
    setPlacing(true);
    setBetError(null);
    setSettled(null);
    const roundId = crash.roundId;
    if (!roundId) {
      setBetError("no round is open");
      setPlacing(false);
      return;
    }
    const result = await betting.placeBet({
      roundId,
      amount: amount.trim(),
      ...(autoCashout && autoAt.trim() ? { autoCashout: autoAt.trim() } : {}),
      idempotencyKey: newIdempotencyKey(),
    });
    setPlacing(false);
    if (result.ok) {
      setOpenBet({ betId: result.betId, amount: amount.trim(), roundId });
      return;
    }
    setOpenBet(null);
    setBetError(refusalMessage(result.reason, result.code));
  }

  async function cashOut(): Promise<void> {
    if (!openBet || cashingOutRef.current) return;
    cashingOutRef.current = true;
    setCashingOut(true);
    try {
      const result = await betting.cashout(openBet.betId);
      if (!result.ok) {
        setBetError(refusalMessage(result.reason ?? "the cash out was refused", undefined));
      }
    } finally {
      // A rejected request must not leave cash-out permanently disabled.
      cashingOutRef.current = false;
      setCashingOut(false);
    }
  }

  return (
    <div className="gp-enter flex min-h-full flex-col gap-3 p-3">
      {/* One polite live region for state, results and errors. No tick text. */}
      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="crash-announcement"
      >
        {announcement}
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          data-testid="rules-button"
          onClick={() => setRulesOpen(true)}
          className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center rounded-lg border border-[var(--border)] px-3 text-[var(--text-sm)] font-semibold text-[var(--text-secondary)]"
        >
          📖 Rules &amp; RTP
        </button>
      </div>

      {/* recent rounds */}
      <div className="gp-stagger no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3">
        {recentRounds.length === 0 ? (
          <span className="py-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            Round history appears here after the first crash
          </span>
        ) : (
          recentRounds.map((round, i) => (
            <Chip
              key={`${round.roundId}-${i}`}
              data-testid={`recent-round-${i}`}
              onClick={() => setDetailRound(round)}
            >
              <Multiplier value={round.crashPoint} size="sm" />
            </Chip>
          ))
        )}
      </div>

      {/* canvas */}
      <div className="cp-card gp-stage relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]"
        style={{ height: "42vh", minHeight: 220 }}>
        <canvas ref={canvasRef} className="block h-full w-full" />
        {canvasFailed ? (
          <div className="absolute inset-0 grid place-items-center px-6 text-center text-[var(--text-sm)] text-[var(--text-muted)]">
            Animation unavailable on this device. Rounds and betting still work.
          </div>
        ) : null}
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
          <Badge tone={running ? "live" : "neutral"} pulse={running}>
            {running ? "LIVE" : crash.status === "crashed" ? "CRASHED" : "WAITING"}
          </Badge>
        </div>
        {openBet ? (
          <div className="pointer-events-none absolute right-3 top-3">
            <Badge tone="success">🎉 Stake placed: {openBet.amount}</Badge>
          </div>
        ) : null}
      </div>

      {betError ? (
        <InlineMessage tone="error" data-testid="bet-error" className="rounded-lg bg-[var(--danger)]/10 p-2">
          {betError}
        </InlineMessage>
      ) : null}
      {settled ? (
        <InlineMessage tone="success" data-testid="settled" className="rounded-lg bg-[var(--success)]/10 p-2">
          Cashed out. The server returned {settled.payout}.
        </InlineMessage>
      ) : null}
      {!betting.connected ? (
        <p className="rounded-lg bg-[var(--surface-2)] p-2 text-sm text-[var(--text-muted)]" data-testid="offline">
          Not connected — betting is unavailable until the live connection is restored.
        </p>
      ) : null}

      {/* bet panel */}
      <Card className="gp-panel flex flex-col gap-3 p-3">
        <div className="flex gap-2">
          {[2, 5, 10].map((mult) => (
            <Chip
              key={mult}
              className="flex-1"
              onClick={() => {
                const cur = Number(amount || "0");
                if (Number.isFinite(cur) && cur > 0) {
                  setAmount(String(Number((cur * mult).toFixed(8))));
                }
              }}
            >
              {mult}×
            </Chip>
          ))}
        </div>

        <AmountInput value={amount} onChange={setAmount} min="1" max="100000" />

        <div className="flex items-center justify-between">
          <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Auto cash-out</span>
          <Switch value={autoCashout} onChange={setAutoCashout} label="Auto cash-out" />
        </div>
        {autoCashout ? (
          <div className="flex items-center gap-2">
            <input
              inputMode="decimal"
              value={autoAt}
              onChange={(e) => {
                const v = e.target.value.replace(/[^\d.]/g, "");
                // clamp: auto cash-out must be > 1.00 and <= 1000.00
                const n = Number(v);
                if (Number.isFinite(n) && (n < 1.01 || n > 1000)) {
                  setAutoAtError("Use a multiplier between 1.01× and 1000×.");
                  return;
                }
                setAutoAtError(null);
                setAutoAt(v);
              }}
              aria-label="Auto cash-out multiplier"
              aria-invalid={autoAtError ? true : undefined}
              className="gp-input tabular-nums h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] font-bold"
            />
            <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
          </div>
        ) : null}
        {autoAtError ? (
          <InlineMessage tone="error" className="text-[var(--text-xs)]">{autoAtError}</InlineMessage>
        ) : null}

        {openBet ? (
          waiting ? (
            <Button variant="warning" size="lg" fullWidth loading={cancelling} onClick={() => void cancelBet()} data-testid="cancel-bet">
              Cancel bet
            </Button>
          ) : (
            <Button variant="success" size="lg" fullWidth loading={cashingOut} disabled={cashingOut} onClick={() => void cashOut()} data-testid="cash-out" className="gp-glow-success cp-btn">
              💰 Cash out {running ? `@ ${crash.multiplier.toFixed(2)}×` : "this bet"}
            </Button>
          )
        ) : running && !queued ? (
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={!betting.connected || placing}
            loading={placing}
            onClick={() => setQueued(true)}
            data-testid="place-bet"
          >
            Bet next round
          </Button>
        ) : running && queued ? (
          <Button variant="warning" size="lg" fullWidth onClick={() => setQueued(false)} data-testid="cancel-queued">
            Queued — cancel
          </Button>
        ) : waiting && !openBet ? (
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={!canBetNow}
            loading={placing}
            onClick={() => void place()}
            data-testid="place-bet"
          >
            {queued ? "Placing…" : `🚀 Bet ${amount}`}
          </Button>
        ) : (
          <Button fullWidth disabled size="lg" data-testid="place-bet">
            ⏳ Wait for round
          </Button>
        )}
      </Card>

      {/* tabs */}
      <Card className="gp-panel flex flex-col">
        <div className="flex gap-2 border-b border-[var(--border)] p-2">
          {([["all", "🎰 All"], ["wins", "✨ Wins"], ["mine", "🎯 Mine"], ["chat", "💬 Chat"]] as const).map(([t, label]) => (
            <Chip key={t} active={tab === t} onClick={() => setTab(t)} className="flex-1">
              {label}
            </Chip>
          ))}
        </div>
        {tab === "chat" ? (
          <ChatPanel />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={tab === "mine" ? "🎯" : "🎰"}
            title={
              tab === "mine"
                ? "No bets this round"
                : tab === "wins"
                  ? "No wins yet"
                  : "Waiting for bets"
            }
            message={
              tab === "mine"
                ? "Place a bet to see it listed here with live cash-out."
                : tab === "wins"
                  ? "Winning bets appear here the moment they cash out."
                  : "Bets from every player appear here in real time."
            }
          />
        ) : (
          <ul className="flex max-h-64 flex-col divide-y divide-[var(--border)] overflow-y-auto">
            {rows.map((row) => (
              <li
                key={row.key}
                className="gp-fade flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="truncate text-[var(--text-secondary)]">
                  {tab === "mine" ? "Your bet" : row.username}
                </span>
                <span className="tabular-nums font-bold text-[var(--text-base)]">
                  {row.amount}
                </span>
                {row.multiplier ? <Multiplier value={Number(row.multiplier)} /> : null}
                {row.payout && Number(row.payout) > 0 ? (
                  <Badge tone="success">{row.payout}</Badge>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {feedStatus === "disconnected" ? (
          <p className="px-3 py-2 text-xs text-[var(--text-secondary)]">
            Reconnecting to the live feed…
          </p>
        ) : null}
      </Card>

      <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />
      <RoundDetailSheet round={detailRound} onClose={() => setDetailRound(null)} />
    </div>
  );
}
