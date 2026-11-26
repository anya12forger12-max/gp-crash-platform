import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useBetting } from "../../realtime/RealtimeProvider.js";
import { realtimeSocket } from "../../realtime/socket.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { useDispatch, useSelector } from "react-redux";
import { Button, AmountInput, Card, Multiplier, Badge, Chip, EmptyState, Switch } from "@gp/ui";
import { ChatPanel } from "../chat/chat-panel.js";
import { CrashRenderer } from "./canvas.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated, roundSnapshot } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { hapticNotification } from "../../lib/native-bridge.js";
import { ART, SceneBackdrop } from "../../components/visual-system.js";
import { CheckCircle2, Hourglass, MessageCircle, Rocket, Sparkles, Target, Ticket, Wallet } from "lucide-react";

/** One rendered feed row. `username` is already a server-side pseudonym. */
interface FeedRow {
  key: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
}

/**
 * A tiny, decorative pulse of the last crashes. It uses confirmed server
 * outcomes only and never predicts the next one; the chips stay the accessible
 * record of the round history.
 */
function RoundSparkline({ values }: { values: number[] }) {
  const gradientId = useId().replace(/:/g, "");
  const points = values.slice(0, 12).reverse();
  if (points.length < 2) return null;
  const width = 132;
  const height = 34;
  const pad = 3;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points.map((value, index) => ({
    x: pad + (index * (width - pad * 2)) / (points.length - 1),
    y: height - pad - ((value - min) / span) * (height - pad * 2),
  }));
  const line = coords.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${pad},${height - pad} ${line} ${width - pad},${height - pad}`;
  const last = coords[coords.length - 1]!;
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${width} ${height}`}
      className="h-9 w-[132px] shrink-0 overflow-visible"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.45" />
          <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#${gradientId})`} />
      <polyline
        points={line}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.8" fill="var(--primary)" />
      <circle cx={last.x} cy={last.y} r="5.5" fill="var(--primary)" opacity="0.22" />
    </svg>
  );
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
  const navigate = useNavigate();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recent = useSelector((s: RootState) => s.session.recentCrashPoints);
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
  const [betError, setBetError] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ payout: string; betId: string } | null>(null);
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
  useEffect(() => {
    const socket = realtimeSocket();
    if (!socket) return;
    const onCashed = (payload: { betId: string; payout: string; balance: string }) => {
      setSettled({ betId: payload.betId, payout: payload.payout });
      setOpenBet(null);
      dispatch(balanceUpdated(payload.balance));
      // a real device gets a success buzz the instant the wallet pays out
      void hapticNotification("success");
    };
    const onRejected = () => {
      setOpenBet(null);
    };
    socket.on("bet:cashed_out", onCashed);
    socket.on("bet:rejected", onRejected);
    return () => {
      socket.off("bet:cashed_out", onCashed);
      socket.off("bet:rejected", onRejected);
    };
  }, [dispatch]);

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
    if (!openBet) return;
    const result = await betting.cashout(openBet.betId);
    if (!result.ok) {
      setBetError(refusalMessage(result.reason ?? "the cash out was refused", undefined));
    }
  }

  return (
    <div className="relative flex min-h-full flex-col gap-3 p-3">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <SceneBackdrop artwork={ART.crash} scrim="strong" opacity={0.22} />
      </div>
      {/* recent rounds */}
      <div className="no-scrollbar -mx-3 flex items-center gap-2 overflow-x-auto px-3">
        {recent.length === 0 ? (
          <span className="py-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            Round history appears here after the first crash
          </span>
        ) : (
          <>
            <RoundSparkline values={recent} />
            {recent.map((cp, i) => (
              <Chip key={`${cp}-${i}`} onClick={() => navigate("/fairness")}>
                <Multiplier value={cp} size="sm" />
              </Chip>
            ))}
          </>
        )}
      </div>

      {/* canvas + flight HUD */}
      <div
        className="relative overflow-hidden rounded-[var(--radius-lg)] border border-[var(--hairline)] bg-[var(--surface)] shadow-md"
        style={{ height: "42vh", minHeight: 220 }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[var(--primary)] opacity-20 blur-3xl" />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
          <div className="flex items-center gap-2">
            <Badge tone={running ? "live" : crash.status === "crashed" ? "danger" : "neutral"} pulse={running}>
              {running ? "LIVE" : crash.status === "crashed" ? "CRASHED" : "WAITING"}
            </Badge>
            {running ? (
              <span className="glass rounded-[var(--radius-chip)] px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Round {crash.roundId ? crash.roundId.slice(0, 8) : "—"}
              </span>
            ) : null}
          </div>
          {openBet ? (
            <Badge tone="success"><CheckCircle2 size={12} aria-hidden /> Stake placed: {openBet.amount}</Badge>
          ) : null}
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-[color-mix(in_srgb,var(--bg)_85%,transparent)] to-transparent p-3 pt-10">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--text-muted)]">
              {crash.status === "crashed" ? "Crashed at" : "Multiplier"}
            </p>
            <Multiplier value={crash.multiplier} crashed={crash.status === "crashed"} size="md" />
          </div>
          <p className="text-right text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {crash.status === "running"
              ? "Cash out before it flies"
              : crash.status === "crashed"
                ? "Next round starting soon"
                : "Place your stake to join"}
          </p>
        </div>
      </div>

      {betError ? (
        <p
          role="alert"
          data-testid="bet-error"
          className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--danger)]"
        >
          {betError}
        </p>
      ) : null}
      {settled ? (
        <p
          role="status"
          data-testid="settled"
          className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] bg-[color-mix(in_srgb,var(--success)_14%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--success)]"
        >
          Cashed out. The server returned {settled.payout}.
        </p>
      ) : null}
      {!betting.connected ? (
        <p
          className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] p-3 text-[var(--text-sm)] text-[var(--warning)]"
          data-testid="offline"
        >
          Not connected — betting is unavailable until the live connection is restored.
        </p>
      ) : null}

      {/* bet panel */}
      <Card className="flex flex-col gap-3 p-4 shadow-md">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Your move</p>
            <h2 className="font-display text-[var(--text-lg)] font-extrabold">Place your stake</h2>
          </div>
          <Badge tone={betting.connected ? "success" : "warning"}>
            {betting.connected ? "Connected" : "Reconnecting"}
          </Badge>
        </div>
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
                if (Number.isFinite(n) && (n < 1.01 || n > 1000)) return;
                setAutoAt(v);
              }}
              aria-label="Auto cash-out multiplier"
              className="tabular-nums h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] font-bold"
            />
            <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
          </div>
        ) : null}

        {openBet ? (
          waiting ? (
            <Button variant="warning" size="lg" fullWidth loading={cancelling} onClick={() => void cancelBet()} data-testid="cancel-bet">
              Cancel bet
            </Button>
          ) : (
            <Button variant="success" size="lg" fullWidth loading={cancelling} onClick={() => void cashOut()} data-testid="cash-out">
              <Wallet size={16} aria-hidden /> Cash out {running ? `@ ${crash.multiplier.toFixed(2)}×` : "this bet"}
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
            {queued ? "Placing…" : <><Rocket size={17} aria-hidden /> Bet {amount}</>}
          </Button>
        ) : (
          <Button fullWidth disabled size="lg" data-testid="place-bet">
            <><Hourglass size={17} aria-hidden /> Wait for round</>
          </Button>
        )}
      </Card>

      {/* tabs */}
      <Card className="flex flex-col shadow-md">
        <div className="grid grid-cols-4 gap-1 border-b border-[var(--hairline)] p-1 sm:gap-2 sm:p-2">
          {([["all", "All", Ticket], ["wins", "Wins", Sparkles], ["mine", "Mine", Target], ["chat", "Chat", MessageCircle]] as const).map(([t, label, Icon]) => (
            <Chip key={t} active={tab === t} onClick={() => setTab(t)} className="flex min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] sm:flex-row sm:gap-1.5 sm:text-sm">
              <span className="hidden sm:inline-flex"><Icon size={15} aria-hidden /></span>
              {label}
            </Chip>
          ))}
        </div>
        {tab === "chat" ? (
          <ChatPanel />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={tab === "mine" ? <Target size={28} aria-hidden /> : <Ticket size={28} aria-hidden />}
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
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="truncate text-[var(--text-muted)]">
                  {tab === "mine" ? "Your bet" : row.username}
                </span>
                <span className="tabular-nums font-display font-bold text-[var(--text-base)]">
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
          <p className="px-3 py-2 text-xs text-[var(--text-muted)]">
            Reconnecting to the live feed…
          </p>
        ) : null}
      </Card>
    </div>
  );
}
