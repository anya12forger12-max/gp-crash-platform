import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useBetting, type BetResult } from "../../realtime/RealtimeProvider.js";
import { realtimeSocket } from "../../realtime/socket.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { useDispatch, useSelector } from "react-redux";
import { Button, AmountInput, BettingControls, Card, Multiplier, Badge, Chip, EmptyState, Input, Switch } from "@gp/ui";
// Leaf import only -- the shared-types barrel pulls in server HMAC helpers.
import { toDecimal } from "@gp/shared-types/money";
import { ChatPanel } from "../chat/chat-panel.js";
import { CrashRenderer } from "./canvas.js";
import { AutoPlayControls, DEFAULT_AUTOPLAY, type AutoPlayConfig } from "./autoplay-controls.js";
import { isCashoutShortcut } from "./prompt4.js";
import { SoundToggle } from "./components/index.js";
import { playCue } from "./sound.js";
import { GameGuide } from "./game-guide.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated, roundSnapshot } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { hapticNotification, writeClipboard } from "../../lib/native-bridge.js";
import { TopWinsPanel } from "./top-wins-panel.js";
import { MotionFeedback } from "../../motion/index.js";

/** One rendered feed row. `username` is already a server-side pseudonym. */
interface FeedRow {
  key: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
}

type FeedTab = "all" | "wins" | "mine" | "chat" | "top";

const FEED_TABS = [
  ["all", "🎰 All"],
  ["wins", "✨ Wins"],
  ["mine", "🎯 Mine"],
  ["chat", "💬 Chat"],
  ["top", "🏆 Top"],
] as const;

const CRASH_FEED_PANEL_ID = "crash-feed-panel";

function feedTabId(tab: FeedTab): string {
  return `crash-feed-tab-${tab}`;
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
/**
 * Auto cash-out is a server-side multiplier, so it must be a canonical money
 * string when sent. While the player is typing we allow partial input; the
 * check runs only when a stake is actually placed.
 */
function autoCashoutError(value: string): string | null {
  const at = value.trim();
  if (!at) return "Enter an auto cash-out multiplier.";
  try {
    const multiplier = toDecimal(at);
    if (multiplier.lte(1) || multiplier.gt(1000)) {
      return "Auto cash-out must be greater than 1 and at most 1000.";
    }
  } catch {
    return "Enter a valid auto cash-out multiplier.";
  }
  return null;
}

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

/**
 * Client-side Auto Play guardrails. The thresholds are money strings, so the
 * comparison is done with decimal.js via the shared helper -- never by casting
 * to Number. The server remains the only authority on the balance itself; this
 * only decides whether the next stake may be sent.
 */
function autoplayStopReason(
  config: AutoPlayConfig,
  startCash: string,
  cash: string,
  singleWin: string,
): string | null {
  try {
    const start = toDecimal(startCash);
    const now = toDecimal(cash);
    const win = toDecimal(singleWin);
    if (config.stopOnLoss !== null && start.minus(now).gte(toDecimal(config.stopOnLoss))) {
      return `your cash decreased by ${config.stopOnLoss}`;
    }
    if (config.stopOnGain !== null && now.minus(start).gte(toDecimal(config.stopOnGain))) {
      return `your cash increased by ${config.stopOnGain}`;
    }
    if (config.stopOnSingleWin !== null && win.gte(toDecimal(config.stopOnSingleWin))) {
      return `a single win reached ${config.stopOnSingleWin}`;
    }
  } catch {
    // A malformed threshold cannot stop a session; AutoPlayControls validates
    // before starting, so this is only a defensive guard.
  }
  return null;
}

export function CrashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recent = useSelector((s: RootState) => s.session.recentCrashPoints);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CrashRenderer | null>(null);
  // Some WebViews and headless browsers have no usable WebGL context. Pixi
  // rejects `Application.init()` there; without a catch that became an
  // unhandled rejection and an empty black canvas. The live HUD is plain DOM,
  // so the round stays fully playable -- only the flight drawing is skipped.
  const [canvasFailed, setCanvasFailed] = useState(false);
  const [tab, setTab] = useState<FeedTab>("all");
  const [guideOpen, setGuideOpen] = useState(false);
  const [autoplay, setAutoplay] = useState<AutoPlayConfig>(DEFAULT_AUTOPLAY);
  const [autoplayRemaining, setAutoplayRemaining] = useState<number | null>(null);
  const [autoplayStarting, setAutoplayStarting] = useState(false);
  const [autoplayNotice, setAutoplayNotice] = useState<string | null>(null);
  /** Refs keep the socket/ticker callbacks off the React dependency treadmill. */
  const autoplayRoundRef = useRef<string | null>(null);
  const autoplayCountedRef = useRef<string | null>(null);
  /** A settled round's balance check is in flight; do not open the next stake yet. */
  const autoplayEvaluatingRef = useRef(false);
  const autoplayStartCashRef = useRef<string>("0");
  const autoplayLastWinRef = useRef<string>("0");
  const autoplayConfigRef = useRef(autoplay);
  autoplayConfigRef.current = autoplay;
  const autoplayActiveRef = useRef<number | null>(autoplayRemaining);
  autoplayActiveRef.current = autoplayRemaining;
  /** A run token makes every async answer check that it still belongs to the run. */
  const autoplayRunRef = useRef(0);
  const autoplayStartingRef = useRef(false);
  /** The stake and stop rules are frozen at start; typing mid-run cannot change them. */
  const autoplayPlanRef = useRef<{
    config: AutoPlayConfig;
    amount: string;
    autoCashout: boolean;
    autoAt: string;
  } | null>(null);
  /** Only the run's own settlement is allowed to satisfy "stop on single win". */
  const autoplayBetIdRef = useRef<string | null>(null);
  /**
   * A missing acknowledgement is not a refusal: the server may have accepted
   * the stake and lost the answer. Keep the same key for that panel+round until
   * the server gives a definitive answer, or a retry would double-spend.
   */
  const primaryKeyRef = useRef<{ roundId: string; key: string } | null>(null);
  const secondKeyRef = useRef<{ roundId: string; key: string } | null>(null);
  /** One shortcut action per bet: repeat keys and held keys never double-fire. */
  const cashoutShortcutBetRef = useRef<string | null>(null);
  const feed = useSelector((s: RootState) => s.feed);
  const feedStatus = feed.status;

  // the three tabs are three views of the same live stream, normalised to one
  // row shape so the renderer does not need per-tab field handling
  const rows = useMemo<FeedRow[]>(() => {
    // The Top tab is server-rendered by TopWinsPanel, not by this live feed.
    if (tab === "top") return [];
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
  const connectedRef = useRef(betting.connected);
  connectedRef.current = betting.connected;
  const balance = useSelector((s: RootState) => s.session.balance);
  const balanceRef = useRef(balance);
  balanceRef.current = balance;

  /**
   * Aviator's second stake. It is opt-in: the original single-stake panel keeps
   * its exact labels/test ids, so existing screens and tests never see a second
   * button they did not ask for. The canonical Game service already keys bets by
   * `betId` and dedupes only by idempotency key, so two fresh keys in one round
   * are two independent server-authoritative bets -- no backend change needed.
   */
  const [secondEnabled, setSecondEnabled] = useState(false);
  const [secondAmount, setSecondAmount] = useState("10");
  const [secondAutoCashout, setSecondAutoCashout] = useState(false);
  const [secondAutoAt, setSecondAutoAt] = useState("2.00");
  const [secondBet, setSecondBet] = useState<{ betId: string; amount: string; roundId: string } | null>(null);
  const [secondPlacing, setSecondPlacing] = useState(false);
  const [secondCancelling, setSecondCancelling] = useState(false);
  const [secondQueued, setSecondQueued] = useState(false);
  const [secondBetError, setSecondBetError] = useState<string | null>(null);
  const [secondSettled, setSecondSettled] = useState<string | null>(null);
  const openBetRef = useRef(openBet);
  openBetRef.current = openBet;
  const secondBetRef = useRef(secondBet);
  secondBetRef.current = secondBet;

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
      // WebGL/WebGPU unavailable: keep the DOM HUD authoritative and show a
      // calm fallback instead of a blank canvas plus an unhandled rejection.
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

  /** Re-read the authoritative balance after an ambiguous or late acknowledgement. */
  async function refreshBalance(): Promise<void> {
    try {
      const answer = await endpoints.balance();
      dispatch(balanceUpdated(answer.balance));
    } catch {
      // Offline: the last known balance is better than showing nothing.
    }
  }

  /** A late ack must not paint a bet onto a round that has already ended. */
  function roundStillOpen(roundId: string): boolean {
    const current = crashRef.current;
    return current.roundId === roundId && current.status !== "crashed";
  }

  type KeySlot = { current: { roundId: string; key: string } | null };
  function betKey(slot: KeySlot, roundId: string): string {
    if (slot.current?.roundId !== roundId) slot.current = { roundId, key: newIdempotencyKey() };
    return slot.current.key;
  }
  function isUnconfirmed(result: BetResult): boolean {
    return (
      !result.ok &&
      (result.reason === "not connected" ||
        result.reason?.includes("did not answer in time") === true)
    );
  }
  function resolveBetKey(slot: KeySlot, result: BetResult): void {
    if (result.ok || !isUnconfirmed(result)) slot.current = null;
    else void refreshBalance();
  }

  // poll the current round so the screen is correct even before the socket lands
  useEffect(() => {
    let stop = false;
    /**
     * A deep link or reload lands here before the socket has delivered any
     * balance event, so the header used to read 0₹ while the wallet actually
     * held funds. Load the authoritative REST balance once on mount; later
     * updates still arrive from the socket and remain authoritative.
     */
    const balanceAtStart = balanceRef.current;
    void endpoints.balance()
      .then((b) => {
        // A socket balance event that landed while this request was in flight
        // is fresher than the REST snapshot; do not clobber it.
        if (!stop && balanceRef.current === balanceAtStart) dispatch(balanceUpdated(b.balance));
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
        const status = state.status as "waiting" | "running" | "crashed";
        const crashPoint = state.crashPoint != null ? Number(state.crashPoint) : undefined;
        dispatch(
          roundSnapshot({
            roundId: state.roundId,
            status,
            startedAt: state.startsAt ? Date.parse(state.startsAt) : null,
            crashPoint,
            // An absent field is not an empty commitment: keep the last server
            // hash instead of clearing the fairness panel on every poll.
            ...(state.serverSeedHash !== undefined ? { serverSeedHash: state.serverSeedHash } : {}),
            // The countdown belongs to the server. Never overwrite a fresh
            // snapshot with an invented one when the REST answer has none.
            ...(state.nextRoundIn !== undefined ? { nextRoundIn: state.nextRoundIn } : {}),
            // A running poll has no crash point: keep the last tick the server
            // confirmed instead of resetting the HUD and cash-out label to 1×.
            ...(status === "running" ? {} : { multiplier: crashPoint ?? 1 }),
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
      // The frame is addressed to the user, not to a slot, so it must be routed
      // by the exact bet id the server acknowledged. Treating an unknown id as
      // the primary bet once cleared an unrelated live stake on a failed second
      // cash-out and let a foreign payout stop Auto Play.
      let matched = false;
      if (payload.betId === secondBetRef.current?.betId) {
        setSecondSettled(payload.payout);
        setSecondBet(null);
        matched = true;
      } else if (payload.betId === openBetRef.current?.betId) {
        setSettled({ betId: payload.betId, payout: payload.payout });
        setOpenBet(null);
        if (payload.betId === autoplayBetIdRef.current) {
          autoplayLastWinRef.current = payload.payout;
        }
        matched = true;
      }
      dispatch(balanceUpdated(payload.balance));
      // a real device gets a success buzz the instant the wallet pays out
      void hapticNotification("success");
      // Optional, opt-in and presentation-only; never delays the settlement.
      // Reuses the prompt-4 sound preference/cue engine, never a second one.
      if (matched) playCue("cashout");
    };
    /**
     * `bet:rejected` has no bet id and is emitted for every refusal on the
     * user's socket -- a second stake, a cash-out, a cancel, a rate limit. The
     * per-call acknowledgement already reports each of those to the panel that
     * sent it, so mutating global state here would discard a live bet.
     */
    socket.on("bet:cashed_out", onCashed);
    return () => {
      socket.off("bet:cashed_out", onCashed);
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
    if (crash.status !== "crashed") return;
    if (openBet?.roundId === crash.roundId) setOpenBet(null);
    if (secondBet?.roundId === crash.roundId) setSecondBet(null);

    if (
      autoplayRemaining === null ||
      autoplayRoundRef.current !== crash.roundId ||
      autoplayCountedRef.current === crash.roundId
    ) {
      return;
    }
    autoplayCountedRef.current = crash.roundId;
    autoplayEvaluatingRef.current = true;
    const next = Math.max(0, autoplayRemaining - 1);
    const run = autoplayRunRef.current;
    const plan = autoplayPlanRef.current ?? { config: autoplayConfigRef.current, amount, autoCashout, autoAt };
    const settle = (cash: string) => {
      if (run !== autoplayRunRef.current) return;
      const reason = autoplayStopReason(
        plan.config,
        autoplayStartCashRef.current,
        cash,
        autoplayLastWinRef.current,
      );
      if (reason) stopAutoplay(`Auto Play stopped: ${reason}.`);
      else if (next === 0) stopAutoplay(`Auto Play finished ${plan.config.rounds} rounds.`);
      else setAutoplayRemaining(next);
    };
    void endpoints.balance()
      .then((answer) => {
        dispatch(balanceUpdated(answer.balance));
        settle(answer.balance);
      })
      .catch(() => {
        // Offline: the last authoritative balance is better than none.
        settle(balance);
      })
      .finally(() => {
        if (run === autoplayRunRef.current) autoplayEvaluatingRef.current = false;
      });
  }, [crash.status, crash.roundId, openBet, secondBet, autoplayRemaining, balance, dispatch, amount, autoCashout, autoAt]);

  const running = crash.status === "running";
  const waiting = crash.status === "waiting";
  const canBetNow = (running || waiting) && !openBet && !placing && betting.connected;

  /** The cash-out label may only quote a multiplier the server last confirmed. */
  const confirmedMultiplier = Number.isFinite(crash.multiplier) ? crash.multiplier.toFixed(2) : null;
  const seedHash = crash.serverSeedHash;
  /** Announce only server facts: no local percentages, timers or predictions. */
  const liveMessage =
    crash.status === "crashed" && crash.crashPoint !== undefined
      ? `Round crashed at ${crash.crashPoint}×.`
      : waiting
        ? crash.nextRoundIn !== undefined
          ? `Next round in ${crash.nextRoundIn} seconds.`
          : "Waiting for the next round."
        : running
          ? "Round is live."
          : "";

  function onFeedTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, current: FeedTab): void {
    const index = FEED_TABS.findIndex(([value]) => value === current);
    let nextIndex = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % FEED_TABS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + FEED_TABS.length) % FEED_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = FEED_TABS.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const next = FEED_TABS[nextIndex]![0];
    setTab(next);
    document.getElementById(feedTabId(next))?.focus();
  }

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
    if (queued && waiting && crash.roundId && !openBet && !placing && autoplayRemaining === null) {
      setQueued(false);
      void (async () => {
        setPlacing(true);
        const roundId = crash.roundId;
        const multiplierError = autoCashout ? autoCashoutError(autoAt) : null;
        if (multiplierError) {
          setPlacing(false);
          setBetError(multiplierError);
          return;
        }
        const result = await betting.placeBet({
          roundId, amount: amount.trim(),
          ...(autoCashout && autoAt.trim() ? { autoCashout: autoAt.trim() } : {}),
          idempotencyKey: betKey(primaryKeyRef, roundId),
        });
        setPlacing(false);
        resolveBetKey(primaryKeyRef, result);
        if (result.ok && roundStillOpen(roundId)) {
          setOpenBet({ betId: result.betId, amount: amount.trim(), roundId });
        } else if (result.ok) {
          setBetError("Your stake was accepted after the round ended. Check your balance before betting again.");
          void refreshBalance();
        } else {
          setBetError(refusalMessage(result.reason, result.code));
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, waiting]);

  // Auto Play owns only the primary stake: one fresh key per waiting round.
  useEffect(() => {
    if (autoplayRemaining === null || autoplayRemaining <= 0) return;
    if (!waiting || !crash.roundId || !betting.connected) return;
    if (autoplayEvaluatingRef.current || autoplayRoundRef.current === crash.roundId || queued || openBet || placing) return;
    const plan = autoplayPlanRef.current;
    if (!plan) return;
    const multiplierError = plan.autoCashout ? autoCashoutError(plan.autoAt) : null;
    if (multiplierError) {
      stopAutoplay(`Auto Play stopped: ${multiplierError}`);
      return;
    }
    const roundId = crash.roundId;
    const run = autoplayRunRef.current;
    autoplayRoundRef.current = roundId;
    autoplayLastWinRef.current = "0";
    autoplayBetIdRef.current = null;
    void (async () => {
      setPlacing(true);
      const result = await betting.placeBet({
        roundId,
        amount: plan.amount.trim(),
        ...(plan.autoCashout && plan.autoAt.trim() ? { autoCashout: plan.autoAt.trim() } : {}),
        idempotencyKey: betKey(primaryKeyRef, roundId),
      });
      setPlacing(false);
      resolveBetKey(primaryKeyRef, result);
      if (run !== autoplayRunRef.current) return;
      if (!result.ok) {
        stopAutoplay(`Auto Play stopped: ${refusalMessage(result.reason, result.code)}`);
        return;
      }
      if (roundStillOpen(roundId)) {
        autoplayBetIdRef.current = result.betId;
        setOpenBet({ betId: result.betId, amount: plan.amount.trim(), roundId });
      } else {
        setBetError("Your stake was accepted after the round ended. Check your balance before betting again.");
        void refreshBalance();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, crash.roundId, betting.connected, queued, openBet, placing, autoplayRemaining]);

  useEffect(() => {
    if (betting.connected || autoplayRemaining === null) return;
    stopAutoplay("Auto Play stopped because the live connection was lost.");
  }, [betting.connected, autoplayRemaining]);

  // Aviator's second stake queues and settles exactly like the first, but with
  // its own idempotency key and betId so a cash-out cannot cross the two slots.
  useEffect(() => {
    if (secondQueued && waiting && crash.roundId && !secondBet && !secondPlacing) {
      setSecondQueued(false);
      void (async () => {
        setSecondPlacing(true);
        const roundId = crash.roundId;
        const multiplierError = secondAutoCashout ? autoCashoutError(secondAutoAt) : null;
        if (multiplierError) {
          setSecondPlacing(false);
          setSecondBetError(multiplierError);
          return;
        }
        const result = await betting.placeBet({
          roundId,
          amount: secondAmount.trim(),
          ...(secondAutoCashout && secondAutoAt.trim() ? { autoCashout: secondAutoAt.trim() } : {}),
          idempotencyKey: betKey(secondKeyRef, roundId),
        });
        setSecondPlacing(false);
        resolveBetKey(secondKeyRef, result);
        if (result.ok && roundStillOpen(roundId)) {
          setSecondBet({ betId: result.betId, amount: secondAmount.trim(), roundId });
        } else if (result.ok) {
          setSecondBetError("Your stake was accepted after the round ended. Check your balance before betting again.");
          void refreshBalance();
        } else {
          setSecondBetError(refusalMessage(result.reason, result.code));
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondQueued, waiting]);

  /**
   * Place a real bet.
   *
   * The amount is sent as the exact string the player typed rather than through
   * `Number(...)`, and the idempotency key is held for the whole panel+round until
   * the server answers definitively: a double-tap, a reconnect or an ambiguous
   * timeout cannot become two bets. The outcome is decided entirely by the server's
   * acknowledgement: on a refusal the reason and code are shown rather than a local
   * guess, and a timeout says the bet was *not confirmed* rather than pretending it
   * went through.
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
    const multiplierError = autoCashout ? autoCashoutError(autoAt) : null;
    if (multiplierError) {
      setBetError(multiplierError);
      setPlacing(false);
      return;
    }
    const result = await betting.placeBet({
      roundId,
      amount: amount.trim(),
      ...(autoCashout && autoAt.trim() ? { autoCashout: autoAt.trim() } : {}),
      idempotencyKey: betKey(primaryKeyRef, roundId),
    });
    setPlacing(false);
    resolveBetKey(primaryKeyRef, result);
    if (result.ok && roundStillOpen(roundId)) {
      setOpenBet({ betId: result.betId, amount: amount.trim(), roundId });
      return;
    }
    if (result.ok) {
      setBetError("Your stake was accepted after the round ended. Check your balance before betting again.");
      void refreshBalance();
      return;
    }
    setBetError(refusalMessage(result.reason, result.code));
  }

  async function cashOut(): Promise<void> {
    if (!openBet) return;
    const result = await betting.cashout(openBet.betId);
    if (!result.ok) {
      setBetError(refusalMessage(result.reason ?? "the cash out was refused", undefined));
    }
  }

  /**
   * Prompt 4 §15 / 18_PDF_COMPAT_UX.md: `C` cashes out the live stake via the
   * same handler as the button. `isCashoutShortcut` keeps keystrokes that
   * belong to text fields; repeats, modifiers, open dialogs and a second press
   * for a bet already being cashed out are ignored so one bet cannot fire the
   * authoritative action twice.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (!isCashoutShortcut(event)) return;
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (guideOpen || !running || !openBet) return;
      if (cashoutShortcutBetRef.current === openBet.betId) return;
      cashoutShortcutBetRef.current = openBet.betId;
      event.preventDefault();
      void cashOut();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // cashOut is intentionally re-read from the render that owns the live bet
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guideOpen, running, openBet, betting]);

  function stopAutoplay(message?: string): void {
    autoplayRunRef.current += 1;
    autoplayStartingRef.current = false;
    setAutoplayStarting(false);
    autoplayActiveRef.current = null;
    setAutoplayRemaining(null);
    autoplayRoundRef.current = null;
    autoplayCountedRef.current = null;
    autoplayEvaluatingRef.current = false;
    autoplayPlanRef.current = null;
    autoplayBetIdRef.current = null;
    if (message) setAutoplayNotice(message);
  }

  function startAutoplay(): void {
    if (autoplayStartingRef.current || autoplayRemaining !== null) return;
    autoplayStartingRef.current = true;
    setAutoplayStarting(true);
    autoplayRunRef.current += 1;
    const run = autoplayRunRef.current;
    setAutoplayNotice(null);
    setQueued(false);
    autoplayRoundRef.current = null;
    autoplayCountedRef.current = null;
    autoplayEvaluatingRef.current = false;
    autoplayLastWinRef.current = "0";
    autoplayBetIdRef.current = null;
    autoplayPlanRef.current = {
      config: { ...autoplay },
      amount: amount.trim(),
      autoCashout,
      autoAt,
    };
    // Snapshot the authoritative balance; the stop conditions compare against
    // it, not against the optimistic number on screen. A failed snapshot must
    // not turn a stale `0` in the store into an immediate "cash increased" stop.
    void endpoints.balance()
      .then((answer) => {
        if (run !== autoplayRunRef.current) return;
        if (!connectedRef.current) {
          stopAutoplay("Auto Play stopped because the live connection was lost.");
          return;
        }
        autoplayStartCashRef.current = answer.balance;
        dispatch(balanceUpdated(answer.balance));
        setAutoplayRemaining(autoplay.rounds);
      })
      .catch(() => {
        if (run !== autoplayRunRef.current) return;
        autoplayStartingRef.current = false;
        setAutoplayStarting(false);
        setAutoplayNotice("Auto Play could not read your balance. Try starting again.");
      })
      .finally(() => {
        if (run === autoplayRunRef.current) {
          autoplayStartingRef.current = false;
          setAutoplayStarting(false);
        }
      });
  }

  async function placeSecond(): Promise<void> {
    setSecondPlacing(true);
    setSecondBetError(null);
    setSecondSettled(null);
    const roundId = crash.roundId;
    if (!roundId) {
      setSecondBetError("no round is open");
      setSecondPlacing(false);
      return;
    }
    const multiplierError = secondAutoCashout ? autoCashoutError(secondAutoAt) : null;
    if (multiplierError) {
      setSecondBetError(multiplierError);
      setSecondPlacing(false);
      return;
    }
    const result = await betting.placeBet({
      roundId,
      amount: secondAmount.trim(),
      ...(secondAutoCashout && secondAutoAt.trim() ? { autoCashout: secondAutoAt.trim() } : {}),
      idempotencyKey: betKey(secondKeyRef, roundId),
    });
    setSecondPlacing(false);
    resolveBetKey(secondKeyRef, result);
    if (result.ok && roundStillOpen(roundId)) {
      setSecondBet({ betId: result.betId, amount: secondAmount.trim(), roundId });
      return;
    }
    if (result.ok) {
      setSecondBetError("Your stake was accepted after the round ended. Check your balance before betting again.");
      void refreshBalance();
      return;
    }
    setSecondBetError(refusalMessage(result.reason, result.code));
  }

  async function cancelSecond(): Promise<void> {
    if (!secondBet) return;
    setSecondCancelling(true);
    const result = await betting.cancel(secondBet.betId);
    setSecondCancelling(false);
    if (result.ok) {
      setSecondBet(null);
      setSecondSettled(null);
    } else {
      setSecondBetError(refusalMessage(result.reason ?? "cancel was refused", undefined));
    }
  }

  async function cashOutSecond(): Promise<void> {
    if (!secondBet) return;
    const result = await betting.cashout(secondBet.betId);
    if (!result.ok) {
      setSecondBetError(refusalMessage(result.reason ?? "the cash out was refused", undefined));
    }
  }

  return (
    <div className="flex min-h-full flex-col gap-3 p-3">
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
        {seedHash ? (
          <div
            className="flex shrink-0 items-center gap-2 border-l border-[var(--hairline)] pl-2"
            data-testid="server-seed-hash"
          >
            <span
              className="max-w-[18rem] truncate text-[10px] font-semibold text-[var(--text-muted)]"
              title={seedHash}
            >
              Server seed: {seedHash}
            </span>
            <button
              type="button"
              data-testid="copy-seed-hash"
              aria-label="Copy server seed hash"
              className="glass rounded-[var(--radius-chip)] px-2 py-1 text-[10px] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
              onClick={() => {
                // The bridge owns the platform clipboard; a denied permission
                // must not turn into an unhandled rejection.
                void writeClipboard(seedHash).catch(() => {});
              }}
            >
              Copy
            </button>
            <button
              type="button"
              data-testid="fairness-link"
              aria-label="Verify fairness"
              className="glass rounded-[var(--radius-chip)] px-2 py-1 text-[10px] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
              onClick={() => navigate("/fairness")}
            >
              Fairness
            </button>
          </div>
        ) : null}
      </div>

      {/* canvas + flight HUD */}
      <div
        className="relative overflow-hidden rounded-[var(--radius-lg)] border border-[var(--hairline)] bg-[var(--surface)] shadow-md"
        style={{ height: "42vh", minHeight: 220 }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {canvasFailed ? (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[radial-gradient(circle_at_50%_120%,color-mix(in_srgb,var(--primary)_28%,transparent),transparent_65%)]">
            <div className="text-center">
              <div aria-hidden className="text-4xl opacity-70">✈</div>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Flight animation unavailable here — live multiplier is shown above.
              </p>
            </div>
          </div>
        ) : null}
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
          <div className="pointer-events-auto flex items-center gap-2">
            {openBet ? (
              <Badge tone="success">🎉 Stake placed: {openBet.amount}</Badge>
            ) : null}
            {secondBet ? (
              <Badge tone="success">🎉 Second stake: {secondBet.amount}</Badge>
            ) : null}
            <SoundToggle />
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              aria-label="How to play Crash"
              data-testid="game-guide-open"
              className="glass min-h-11 min-w-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-xs)] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
            >
              ? Rules
            </button>
          </div>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-[color-mix(in_srgb,var(--bg)_85%,transparent)] to-transparent p-3 pt-10">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--text-muted)]">
              {crash.status === "crashed" ? "Crashed at" : "Multiplier"}
            </p>
            <Multiplier value={crash.multiplier} crashed={crash.status === "crashed"} size="md" />
          </div>
          <p className="text-right text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {waiting && crash.nextRoundIn !== undefined
              ? `Next round in ${crash.nextRoundIn}s`
              : crash.status === "running"
                ? confirmedMultiplier
                  ? `${confirmedMultiplier}× confirmed — cash out before it flies`
                  : "Cash out before it flies"
                : crash.status === "crashed"
                  ? "Next round starting soon"
                  : "Place your stake to join"}
          </p>
        </div>
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="crash-live-region"
        className="sr-only"
      >
        {liveMessage}
      </p>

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
        <MotionFeedback
          state={JSON.stringify(settled)}
          role="status"
          ariaLive="polite"
          data-testid="settled"
          className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] bg-[color-mix(in_srgb,var(--success)_14%,transparent)] p-3 text-[var(--text-sm)] font-semibold text-[var(--success)]"
        >
          Cashed out. The server returned {settled.payout}.
        </MotionFeedback>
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
                try {
                  const cur = toDecimal(amount || "0");
                  if (cur.gt(0)) {
                    // Decimal.toString() would emit "2e-8" for tiny stakes,
                    // which the money grammar rejects. Fixed 8dp first, then
                    // trim padding so ordinary amounts stay readable.
                    setAmount(
                      cur.times(mult).toFixed(8).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
                    );
                  }
                } catch {
                  // An invalid amount stays invalid; the input owns that message.
                }
              }}
            >
              {mult}×
            </Chip>
          ))}
        </div>

        <BettingControls
          amount={amount}
          onAmountChange={setAmount}
          min="1"
          max="100000"
        />

        <div className="flex items-center justify-between">
          <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Auto cash-out</span>
          <Switch value={autoCashout} onChange={setAutoCashout} label="Auto cash-out" />
        </div>
        {autoCashout ? (
          <div className="flex items-center gap-2">
            <Input
              inputMode="decimal"
              value={autoAt}
              onChange={(e) => {
                // Allow partial input while typing; the full >1 and <=1000
                // validation runs when the stake is placed.
                setAutoAt(e.target.value.replace(/[^\d.]/g, ""));
              }}
              aria-label="Auto cash-out multiplier"
              className="flex-1 font-bold"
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
              💰 Cash out {running && confirmedMultiplier ? `@ ${confirmedMultiplier}×` : "this bet"}
            </Button>
          )
        ) : running && !queued ? (
          <Button
            variant="primary"
            size="lg"
            fullWidth
            disabled={!betting.connected || placing || autoplayRemaining !== null}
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
        <div className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3">
          <div>
            <p className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Second stake</p>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Run two independent stakes in one round.</p>
          </div>
          <Switch
            value={secondEnabled}
            onChange={setSecondEnabled}
            label="Add second stake"
            disabled={Boolean(secondBet || secondQueued || secondPlacing)}
          />
        </div>
      </Card>

      {secondEnabled ? (
        <Card className="flex flex-col gap-3 p-4 shadow-md" data-testid="second-bet-panel">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Aviator dual bet</p>
              <h2 className="font-display text-[var(--text-base)] font-extrabold">Second stake</h2>
            </div>
            <Badge tone={secondBet ? "success" : "neutral"}>{secondBet ? "In play" : "Ready"}</Badge>
          </div>

          <AmountInput label="Second wager" value={secondAmount} onChange={setSecondAmount} min="1" max="100000" />

          <div className="flex items-center justify-between">
            <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Auto cash-out</span>
            <Switch value={secondAutoCashout} onChange={setSecondAutoCashout} label="Second auto cash-out" />
          </div>
          {secondAutoCashout ? (
            <div className="flex items-center gap-2">
              <Input
                inputMode="decimal"
                value={secondAutoAt}
                onChange={(e) => {
                  setSecondAutoAt(e.target.value.replace(/[^\d.]/g, ""));
                }}
                aria-label="Second auto cash-out multiplier"
                className="flex-1 font-bold"
              />
              <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
            </div>
          ) : null}

          {secondBetError ? (
            <p role="alert" data-testid="second-bet-error" className="text-[var(--text-sm)] font-semibold text-[var(--danger)]">
              {secondBetError}
            </p>
          ) : null}
          {secondSettled ? (
            <p role="status" data-testid="settled-second" className="text-[var(--text-sm)] font-semibold text-[var(--success)]">
              Second stake cashed out. The server returned {secondSettled}.
            </p>
          ) : null}

          {secondBet ? (
            waiting ? (
              <Button variant="warning" size="lg" fullWidth loading={secondCancelling} onClick={() => void cancelSecond()} data-testid="cancel-second-bet">
                Cancel second bet
              </Button>
            ) : (
              <Button variant="success" size="lg" fullWidth loading={secondCancelling} onClick={() => void cashOutSecond()} data-testid="cash-out-second">
                💰 Cash out second {running && confirmedMultiplier ? `@ ${confirmedMultiplier}×` : "this bet"}
              </Button>
            )
          ) : running && !secondQueued ? (
            <Button
              variant="primary"
              size="lg"
              fullWidth
              disabled={!betting.connected || secondPlacing}
              loading={secondPlacing}
              onClick={() => setSecondQueued(true)}
              data-testid="place-second-bet"
            >
              Queue second bet
            </Button>
          ) : secondQueued ? (
            <Button variant="warning" size="lg" fullWidth onClick={() => setSecondQueued(false)} data-testid="cancel-second-queued">
              Second queued — cancel
            </Button>
          ) : waiting ? (
            <Button
              variant="primary"
              size="lg"
              fullWidth
              disabled={!betting.connected || secondPlacing}
              loading={secondPlacing}
              onClick={() => void placeSecond()}
              data-testid="place-second-bet"
            >
              🚀 Bet {secondAmount}
            </Button>
          ) : (
            <Button fullWidth disabled size="lg" data-testid="place-second-bet">
              Wait for round
            </Button>
          )}
        </Card>
      ) : null}

      <AutoPlayControls
        config={autoplay}
        onChange={setAutoplay}
        remaining={autoplayRemaining}
        onStart={startAutoplay}
        onStop={() => stopAutoplay("Auto Play stopped.")}
        disabled={!betting.connected || placing}
        starting={autoplayStarting}
      />
      {autoplayNotice ? (
        <p role="status" data-testid="autoplay-notice" className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-sm)] text-[var(--text-muted)]">
          {autoplayNotice}
        </p>
      ) : null}

      {/* tabs */}
      <Card className="flex flex-col shadow-md">
        <div
          role="tablist"
          aria-label="Crash feed"
          aria-orientation="horizontal"
          className="no-scrollbar flex gap-2 overflow-x-auto border-b border-[var(--hairline)] p-2"
        >
          {FEED_TABS.map(([t, label]) => (
            <Chip
              key={t}
              id={feedTabId(t)}
              role="tab"
              aria-selected={tab === t}
              aria-controls={CRASH_FEED_PANEL_ID}
              // Tabs are not toggle buttons; aria-selected owns their state.
              aria-pressed={undefined}
              tabIndex={tab === t ? 0 : -1}
              active={tab === t}
              onClick={() => setTab(t)}
              onKeyDown={(event) => onFeedTabKeyDown(event, t)}
              className="flex-1"
            >
              {label}
            </Chip>
          ))}
        </div>
        <div
          role="tabpanel"
          id={CRASH_FEED_PANEL_ID}
          aria-labelledby={feedTabId(tab)}
          tabIndex={0}
        >
          {tab === "top" ? (
            <TopWinsPanel />
          ) : tab === "chat" ? (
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
        </div>
      </Card>
      <GameGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}
