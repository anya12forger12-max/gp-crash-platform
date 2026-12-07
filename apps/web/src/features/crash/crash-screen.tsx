import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBetting, type BetResult } from "../../realtime/RealtimeProvider.js";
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
import {
  PANEL_IDS,
  addStakes,
  compareStake,
  isValidStake,
  multiplyStake,
  parseRoundCount,
  parseStake,
  type PanelId,
} from "./stake.js";
import {
  autoSessionsApi,
  normalizeSession,
  unwrapSession,
  unwrapSessions,
  type AutoSession,
  type AutoSessionInput,
} from "./auto-sessions.js";
import {
  asProtocolSocket,
  createProtocolBridge,
  type ProtocolBridge,
  type ProtocolResult,
} from "./protocol.js";

/** One rendered feed row. `username` is already a server-side pseudonym. */
interface FeedRow {
  key: string;
  betId?: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
  panel?: PanelId;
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

function failureMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "the request failed";
}

/** All per-panel UI state lives in one keyed record so a failed request on one
 * panel can never overwrite the other panel's pending state, error or open bet. */
interface OpenBet {
  betId: string;
  amount: string;
  roundId: string;
}

interface PanelState {
  amount: string;
  autoCashout: boolean;
  autoAt: string;
  autoBet: boolean;
  rounds: string;
  target: string;
  balanceBelow: string;
  lossLimit: string;
  openBet: OpenBet | null;
  placing: boolean;
  cancelling: boolean;
  cashingOut: boolean;
  queued: boolean;
  error: string | null;
  settled: { payout: string; betId: string; amount: string } | null;
  session: AutoSession | null;
  autoPending: boolean;
  autoError: string | null;
}

function freshPanel(): PanelState {
  return {
    amount: "10",
    autoCashout: false,
    autoAt: "2.00",
    autoBet: false,
    rounds: "5",
    target: "",
    balanceBelow: "",
    lossLimit: "",
    openBet: null,
    placing: false,
    cancelling: false,
    cashingOut: false,
    queued: false,
    error: null,
    settled: null,
    session: null,
    autoPending: false,
    autoError: null,
  };
}

const panelLabel = (id: PanelId): string => (id === "f" ? "1 (F)" : "2 (S)");
const testId = (id: PanelId, name: string): string => (id === "f" ? name : `${name}-${id}`);

/** Canonical outcome from an optional envelope reply. No bet is assumed. */
function fromProtocolBet(result: ProtocolResult | null): BetResult | null {
  if (!result) return null;
  if (result.ok && result.betId) return { ok: true, betId: result.betId };
  return {
    ok: false,
    reason: result.reason ?? "the protocol did not confirm the bet; nothing was placed",
    code: result.code,
  };
}

export function CrashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recentRounds = useSelector((s: RootState) => s.session.recentRounds);
  const balance = useSelector((s: RootState) => s.session.balance);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CrashRenderer | null>(null);
  const [tab, setTab] = useState<"all" | "wins" | "mine" | "chat">("all");
  const feed = useSelector((s: RootState) => s.feed);
  const feedStatus = feed.status;
  const betting = useBetting();
  const { subscribeOutcomes, connectionId } = betting;

  const [panels, setPanels] = useState<Record<PanelId, PanelState>>(() => ({
    f: freshPanel(),
    s: freshPanel(),
  }));
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const cashingOutRef = useRef<Record<PanelId, boolean>>({ f: false, s: false });
  const bridgeRef = useRef<ProtocolBridge | null>(null);
  if (!bridgeRef.current) bridgeRef.current = createProtocolBridge(null);

  /** Server-published limits. The client check is advisory; the server decides. */
  const [limits, setLimits] = useState({ minBet: "1", maxBet: "100000", autoCashoutMax: "1000" });
  const [rulesOpen, setRulesOpen] = useState(false);
  const [detailRound, setDetailRound] = useState<RecentRound | null>(null);

  const patchPanel = useCallback(
    (id: PanelId, patch: Partial<PanelState> | ((current: PanelState) => Partial<PanelState>)) => {
      setPanels((previous) => {
        const current = previous[id] ?? freshPanel();
        const next = typeof patch === "function" ? patch(current) : patch;
        return { ...previous, [id]: { ...current, ...next } };
      });
    },
    [],
  );

  // the optional Aviator envelope is additive: a gateway without it keeps the
  // canonical colon events, and a gateway with it is preferred for new controls.
  // Rebuild on socket replacement (token refresh / reconnect), and probe at mount
  // so the first bet is not held up by support detection.
  useEffect(() => {
    const bridge = createProtocolBridge(asProtocolSocket(realtimeSocket()));
    bridgeRef.current = bridge;
    void bridge.ensureSupport();
    return () => {
      bridge.close();
      if (bridgeRef.current === bridge) bridgeRef.current = createProtocolBridge(null);
    };
  }, [connectionId]);

  useEffect(() => {
    let stop = false;
    void endpoints.gameRules()
      .then((rules) => {
        if (!stop) {
          setLimits({
            minBet: rules.limits.minBet,
            maxBet: rules.limits.maxBet,
            autoCashoutMax: rules.limits.autoCashoutMax,
          });
        }
      })
      .catch(() => {
        // keep the conservative built-in limits; the server still enforces its own
      });
    return () => { stop = true; };
  }, []);

  // restore any server-owned auto sessions (the server, not this client, is their home)
  useEffect(() => {
    let stop = false;
    void autoSessionsApi.list()
      .then((payload) => {
        if (stop) return;
        for (const id of PANEL_IDS) {
          const session = unwrapSessions(payload).find((row) => row.panel === id);
          if (session) patchPanel(id, { session, autoBet: true });
        }
      })
      .catch(() => {
        // an offline launch must not block manual betting
      });
    return () => { stop = true; };
  }, [patchPanel]);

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

  // A payout is a server acknowledgement, never a local calculation.
  useEffect(() => {
    const settled = panels.f.settled ?? panels.s.settled;
    if (settled) setAnnouncement(`Cash out confirmed. The server paid ${settled.payout}.`);
  }, [panels.f.settled, panels.s.settled]);

  useEffect(() => {
    const error = panels.f.error ?? panels.s.error;
    if (error) setAnnouncement(`Bet error: ${error}`);
  }, [panels.f.error, panels.s.error]);

  useEffect(() => {
    const error = panels.f.autoError ?? panels.s.autoError;
    if (error) setAnnouncement(`Auto bet error: ${error}`);
  }, [panels.f.autoError, panels.s.autoError]);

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
    const socketLive = betting.connected;
    const pull = async () => {
      try {
        // Once the live socket is up its snapshots and round events are
        // authoritative. A cached REST read may resolve later with an older
        // round and roll back the seed commitment used for verification.
        if (stop || socketLive) return;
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
  }, [dispatch, betting.connected]);

  /**
   * The server's outcomes, not local optimism.
   *
   * `bet:cashed_out` carries the payout the wallet actually paid, so that string is
   * displayed verbatim. Nothing in this file multiplies an amount by a multiplier to
   * show a result. The bet id selects the owning panel, so one panel's settlement
   * never clears the other's open stake.
   */
  useEffect(() => {
    const onCashed = (payload: { betId: string; payout: string; balance: string }) => {
      const id = PANEL_IDS.find((panelId) => panelsRef.current[panelId]?.openBet?.betId === payload.betId) ?? "f";
      const amount = panelsRef.current[id]?.openBet?.amount ?? "0";
      patchPanel(id, {
        settled: { betId: payload.betId, payout: payload.payout, amount },
        openBet: null,
        error: null,
      });
      dispatch(balanceUpdated(payload.balance));
    };
    const onRejected = () => {
      // the frame has no bet id, so only the panel with a request in flight owns it
      const id = PANEL_IDS.find((panelId) => panelsRef.current[panelId]?.placing);
      if (id) patchPanel(id, { placing: false, openBet: null });
    };

    // The provider owns the socket and reattaches listeners when it is replaced;
    // the direct subscription keeps older providers and the test harness working.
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
  }, [dispatch, patchPanel, subscribeOutcomes, connectionId]);

  /**
   * A bet still open when its round crashes has lost. There is no per-bet loss
   * frame -- only `round:crash` -- so this is the sole signal. Each panel is
   * cleared independently.
   */
  useEffect(() => {
    if (crash.status !== "crashed") return;
    for (const id of PANEL_IDS) {
      if (panelsRef.current[id]?.openBet?.roundId === crash.roundId) {
        patchPanel(id, { openBet: null, queued: false });
      }
    }
  }, [crash.status, crash.roundId, panels.f.openBet, panels.s.openBet, patchPanel]);

  const running = crash.status === "running";
  const waiting = crash.status === "waiting";
  const combinedStake = useMemo(
    () => addStakes(...PANEL_IDS.map((id) => panels[id]?.openBet?.amount)),
    [panels],
  );

  function validateStake(id: PanelId, amount: string): string | null {
    if (!isValidStake(amount)) {
      return "Enter a stake with at most 8 decimal places (for example 25.50).";
    }
    if (compareStake(amount, limits.minBet) < 0) {
      return `The minimum stake is ${limits.minBet}.`;
    }
    if (compareStake(amount, limits.maxBet) > 0) {
      return `The maximum single stake is ${limits.maxBet}.`;
    }
    const otherOpen = PANEL_IDS.filter((panelId) => panelId !== id)
      .map((panelId) => panelsRef.current[panelId]?.openBet?.amount);
    const combined = addStakes(amount, ...otherOpen);
    if (compareStake(combined, limits.maxBet) > 0) {
      return `Combined active stake would be ${combined}, above the per-player cap ${limits.maxBet}. The server is the authority and will refuse it.`;
    }
    // A zero balance means "not loaded yet" in this store; the gateway and the
    // wallet still enforce the real balance on every wager.
    if (parseStake(balance) !== null && parseStake(balance)! > 0n && compareStake(amount, balance) > 0) {
      return "Not enough balance for that stake. The wallet is the authority.";
    }
    return null;
  }

  function validateAutoAt(value: string): string | null {
    if (!isValidStake(value)) return "Use a decimal multiplier with at most 8 decimal places.";
    if (compareStake(value, "1.01") < 0 || compareStake(value, limits.autoCashoutMax) > 0) {
      return `Use a multiplier between 1.01× and ${limits.autoCashoutMax}×.`;
    }
    return null;
  }

  function validateDecimalField(label: string, value: string): string | null {
    if (!value.trim()) return null;
    if (!isValidStake(value)) return `${label} must be a decimal amount with at most 8 decimals.`;
    return null;
  }

  /**
   * Place a real bet from one panel.
   *
   * The amount is sent as the exact string the player typed rather than through
   * `Number(...)`, and one idempotency key is minted per attempt. If the optional
   * protocol envelope is supported, the same key is its reqId and the canonical
   * fallback replays rather than double-placing when a reply is lost.
   */
  async function place(id: PanelId): Promise<void> {
    const state = panelsRef.current[id] ?? freshPanel();
    const amount = state.amount.trim();
    const stakeError = validateStake(id, amount);
    if (stakeError) {
      patchPanel(id, { error: stakeError });
      return;
    }
    if (state.autoCashout) {
      const targetError = validateAutoAt(state.autoAt);
      if (targetError) {
        patchPanel(id, { error: targetError });
        return;
      }
    }
    const roundId = crashRef.current.roundId;
    if (!roundId) {
      patchPanel(id, { error: "no round is open" });
      return;
    }

    const key = newIdempotencyKey();
    const autoCashout = state.autoCashout ? state.autoAt.trim() : undefined;
    patchPanel(id, { placing: true, error: null, settled: null });

    const canonical = (): Promise<BetResult> =>
      betting.placeBet({
        roundId,
        amount,
        ...(autoCashout ? { autoCashout } : {}),
        idempotencyKey: key,
      });

    let result: BetResult;
    const bridge = bridgeRef.current ?? createProtocolBridge(null);
    if (await bridge.ensureSupport()) {
      const reply = await bridge.request(
        "bet",
        { roundId, panel: id, amount, ...(autoCashout ? { autoCashout } : {}), idempotencyKey: key },
        { reqId: key, expect: ["bet_ok", "bet_err"] },
      );
      result = fromProtocolBet(reply) ?? (await canonical());
    } else {
      result = await canonical();
    }

    if (result.ok) {
      patchPanel(id, {
        placing: false,
        openBet: { betId: result.betId, amount, roundId },
        error: null,
      });
    } else {
      patchPanel(id, { placing: false, openBet: null, error: refusalMessage(result.reason, result.code) });
    }
  }

  async function cancelBet(id: PanelId): Promise<void> {
    const bet = panelsRef.current[id]?.openBet;
    if (!bet) return;
    patchPanel(id, { cancelling: true, error: null });
    const result = await betting.cancel(bet.betId);
    if (result.ok) {
      patchPanel(id, { cancelling: false, openBet: null, settled: null });
    } else {
      patchPanel(id, {
        cancelling: false,
        error: refusalMessage(result.reason ?? "cancel was refused", undefined),
      });
    }
  }

  async function cashOut(id: PanelId): Promise<void> {
    const bet = panelsRef.current[id]?.openBet;
    if (!bet || cashingOutRef.current[id]) return;
    cashingOutRef.current[id] = true;
    patchPanel(id, { cashingOut: true });
    try {
      const result = await betting.cashout(bet.betId);
      if (!result.ok) {
        patchPanel(id, {
          error: refusalMessage(result.reason ?? "the cash out was refused", undefined),
        });
      }
    } finally {
      // A rejected request must not leave cash-out permanently disabled.
      cashingOutRef.current[id] = false;
      patchPanel(id, { cashingOut: false });
    }
  }

  // Fire a queued "bet next round" for each panel when its own WAITING window opens.
  useEffect(() => {
    for (const id of PANEL_IDS) {
      const state = panels[id];
      if (state?.queued && waiting && crash.roundId && !state.openBet && !state.placing) {
        patchPanel(id, { queued: false });
        void place(id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, crash.roundId, panels.f.queued, panels.s.queued]);

  /** Auto-bet sessions are additive: envelope when available, REST otherwise. */
  async function startAuto(id: PanelId): Promise<void> {
    const state = panelsRef.current[id] ?? freshPanel();
    const amount = state.amount.trim();
    const stakeError = validateStake(id, amount);
    if (stakeError) {
      patchPanel(id, { autoError: stakeError });
      return;
    }
    const rounds = parseRoundCount(state.rounds);
    if (rounds === null) {
      patchPanel(id, { autoError: "Rounds must be a whole number above 0." });
      return;
    }
    if (state.autoCashout) {
      const targetError = validateAutoAt(state.autoAt);
      if (targetError) {
        patchPanel(id, { autoError: targetError });
        return;
      }
    }
    for (const [label, value] of [
      ["Target win", state.target],
      ["Balance floor", state.balanceBelow],
      ["Loss limit", state.lossLimit],
    ] as const) {
      const error = validateDecimalField(label, value);
      if (error) {
        patchPanel(id, { autoError: error });
        return;
      }
    }

    const input: AutoSessionInput = {
      panel: id,
      amount,
      rounds,
      stopRules: {
        ...(state.target.trim() ? { singleWinAbove: state.target.trim() } : {}),
        ...(state.balanceBelow.trim() ? { balanceBelow: state.balanceBelow.trim() } : {}),
        ...(state.lossLimit.trim() ? { totalLossLimit: state.lossLimit.trim() } : {}),
      },
      ...(state.autoCashout ? { autoCashout: state.autoAt.trim() } : {}),
    };
    const key = newIdempotencyKey();
    patchPanel(id, { autoPending: true, autoError: null });

    let session: AutoSession | null = null;
    let failure: string | null = null;
    const bridge = bridgeRef.current ?? createProtocolBridge(null);
    if (await bridge.ensureSupport()) {
      const reply = await bridge.request(
        "auto_start",
        { ...input, reqId: key },
        { reqId: key, expect: ["auto_start", "auto_started", "auto_start_ok", "auto_err", "error"] },
      );
      if (reply) {
        if (reply.ok) {
          const source = reply.session ?? reply.data;
          session = normalizeSession(
            source && typeof source === "object" ? { ...source, panel: id } : source,
          );
          if (!session) failure = "Auto bet started but the server returned no session id.";
        } else {
          failure = refusalMessage(reply.reason, reply.code);
        }
      }
    }
    if (!session && !failure) {
      try {
        session = unwrapSession(await autoSessionsApi.create(input));
        if (!session) failure = "Auto bet was not confirmed by the server.";
      } catch (error) {
        failure = failureMessage(error);
      }
    }
    patchPanel(id, {
      autoPending: false,
      session,
      autoBet: session !== null,
      autoError: failure,
    });
  }

  async function stopAuto(id: PanelId): Promise<void> {
    const session = panelsRef.current[id]?.session;
    if (!session) return;
    patchPanel(id, { autoPending: true, autoError: null });
    const key = newIdempotencyKey();
    let stopped = false;
    let failure: string | null = null;
    const bridge = bridgeRef.current ?? createProtocolBridge(null);
    if (await bridge.ensureSupport()) {
      const reply = await bridge.request(
        "auto_stop",
        { panel: id, id: session.id, reqId: key },
        { reqId: key, expect: ["auto_stop", "auto_stopped", "auto_stop_ok", "auto_err", "error"] },
      );
      if (reply) {
        if (reply.ok) stopped = true;
        else failure = refusalMessage(reply.reason, reply.code);
      }
    }
    if (!stopped && !failure) {
      try {
        await autoSessionsApi.stop(session.id);
        stopped = true;
      } catch (error) {
        failure = failureMessage(error);
      }
    }
    patchPanel(id, {
      autoPending: false,
      session: stopped ? null : session,
      autoBet: !stopped,
      autoError: failure,
    });
  }

  /**
   * Both panels' own bets share "My Bets" with the live feed rows. A panel's
   * stake and its settled payout are kept verbatim from the server; the panel
   * label is the only thing added here.
   */
  const ownPanelRows = useMemo<FeedRow[]>(() => {
    return PANEL_IDS.flatMap((id) => {
      const state = panels[id];
      if (!state) return [];
      const rows: FeedRow[] = [];
      if (state.openBet) {
        rows.push({
          key: `open-${id}-${state.openBet.betId}`,
          betId: state.openBet.betId,
          panel: id,
          username: `Panel ${panelLabel(id)}`,
          amount: state.openBet.amount,
        });
      }
      if (state.settled) {
        rows.push({
          key: `settled-${id}-${state.settled.betId}`,
          betId: state.settled.betId,
          panel: id,
          username: `Panel ${panelLabel(id)}`,
          amount: state.settled.amount,
          payout: state.settled.payout,
        });
      }
      return rows;
    });
  }, [panels]);

  // the three tabs are views of the same live stream, normalised to one row shape
  const rows = useMemo<FeedRow[]>(() => {
    if (tab === "wins") {
      return feed.wins.map((w, idx) => ({ key: `w${idx}-${w.at}`, username: w.username, amount: w.amount, multiplier: w.multiplier, payout: w.payout }));
    }
    if (tab === "mine") {
      const mine = feed.mine.map((b) => ({ key: b.betId, betId: b.betId, username: "Your bet", amount: b.amount }));
      // The feed and the panel both learn about the same bet; show it once.
      const localIds = new Set(ownPanelRows.map((row) => row.betId));
      return [...ownPanelRows, ...mine.filter((row) => !localIds.has(row.betId))];
    }
    return feed.all.map((a, idx) => ({
      key: `a${idx}-${a.at}-${a.username}`,
      username: a.username,
      amount: a.amount,
      multiplier: a.multiplier,
      payout: a.payout,
    }));
  }, [tab, feed.all, feed.wins, feed.mine, ownPanelRows]);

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
        {PANEL_IDS.map((id) => panels[id]?.openBet).filter((bet) => bet !== null).map((bet) => (
          <div key={bet?.betId} className="pointer-events-none absolute right-3 top-3">
            <Badge tone="success">🎉 Stake placed: {bet?.amount}</Badge>
          </div>
        ))}
      </div>

      {!betting.connected ? (
        <p className="rounded-lg bg-[var(--surface-2)] p-2 text-sm text-[var(--text-muted)]" data-testid="offline">
          Not connected — betting is unavailable until the live connection is restored.
        </p>
      ) : null}

      {/* Combined exposure is advisory; the game service remains authoritative. */}
      <Card className="gp-panel flex flex-wrap items-center justify-between gap-2 p-3" data-testid="combined-stake">
        <span className="text-[var(--text-sm)] text-[var(--text-secondary)]">
          Combined active stake <strong className="tabular-nums text-[var(--text)]">{combinedStake}</strong>
        </span>
        <span className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Per-player cap {limits.maxBet} · the server enforces the final limit
        </span>
      </Card>

      {/* two independent bet panels */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {PANEL_IDS.map((id) => {
          const panel = panels[id] ?? freshPanel();
          const canBetNow = (running || waiting) && !panel.openBet && !panel.placing && betting.connected && !panel.session;
          return (
            <Card key={id} className="gp-panel flex flex-col gap-3 p-3" data-testid={`panel-${id}`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[var(--text-base)] font-bold text-[var(--text)]">Bet panel {panelLabel(id)}</h2>
                {panel.session ? (
                  <Badge tone="warning">Auto active</Badge>
                ) : null}
              </div>

              <div className="flex gap-2">
                {[2, 5, 10].map((mult) => (
                  <Chip
                    key={mult}
                    className="flex-1"
                    onClick={() => {
                      const current = panelsRef.current[id]?.amount ?? "";
                      if (isValidStake(current)) patchPanel(id, { amount: multiplyStake(current, mult) });
                    }}
                  >
                    {mult}×
                  </Chip>
                ))}
              </div>

              {/* PDF frontend spec: stake input with quick-amount buttons. */}
              <div className="flex flex-wrap gap-2" data-testid={`quick-stakes-${id}`}>
                {["10", "50", "100", "500"]
                  .filter(
                    (value) =>
                      compareStake(value, limits.minBet) >= 0 && compareStake(value, limits.maxBet) <= 0,
                  )
                  .map((value) => (
                    <Chip
                      key={value}
                      aria-label={`Set panel ${panelLabel(id)} stake to ${value}`}
                      onClick={() => patchPanel(id, { amount: value, error: null })}
                    >
                      {value}
                    </Chip>
                  ))}
              </div>

              <div data-testid={`stake-${id}`}>
                <AmountInput
                  id={`stake-input-${id}`}
                  value={panel.amount}
                  onChange={(amount) => patchPanel(id, { amount, error: null })}
                  min={limits.minBet}
                  max={limits.maxBet}
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Auto cash-out</span>
                <Switch
                  value={panel.autoCashout}
                  onChange={(autoCashout) => patchPanel(id, { autoCashout })}
                  label={`Panel ${panelLabel(id)} auto cash-out`}
                />
              </div>
              {panel.autoCashout ? (
                <div className="flex items-center gap-2">
                  <input
                    inputMode="decimal"
                    value={panel.autoAt}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^\d.]/g, "");
                      const error = validateAutoAt(v);
                      patchPanel(id, { autoAt: v, error });
                    }}
                    aria-label={`Panel ${panelLabel(id)} auto cash-out multiplier`}
                    aria-invalid={panel.error ? true : undefined}
                    className="gp-input tabular-nums h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] font-bold"
                  />
                  <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
                </div>
              ) : null}

              <div className="flex items-center justify-between">
                <span className="text-[var(--text-sm)] font-semibold text-[var(--text)]">Auto bet</span>
                <Switch
                  value={panel.autoBet}
                  onChange={(autoBet) => {
                    patchPanel(id, { autoBet });
                    // Turning the switch off while a server session is live must
                    // stop that session; otherwise it would keep betting with no
                    // visible stop control.
                    if (!autoBet && panel.session) void stopAuto(id);
                  }}
                  label={`Panel ${panelLabel(id)} auto bet`}
                />
              </div>
              {panel.autoBet ? (
                <div className="flex flex-col gap-2" data-testid={`auto-settings-${id}`}>
                  <label className="flex items-center justify-between gap-2 text-[var(--text-sm)]">
                    <span className="text-[var(--text-secondary)]">Rounds</span>
                    <input
                      inputMode="numeric"
                      value={panel.rounds}
                      onChange={(e) => patchPanel(id, { rounds: e.target.value.replace(/[^\d]/g, "") })}
                      aria-label={`Panel ${panelLabel(id)} auto rounds`}
                      className="gp-input tabular-nums h-11 w-24 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center font-bold"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-[var(--text-sm)]">
                    <span className="text-[var(--text-secondary)]">Target win</span>
                    <input
                      inputMode="decimal"
                      value={panel.target}
                      onChange={(e) => patchPanel(id, { target: e.target.value.replace(/[^\d.]/g, "") })}
                      aria-label={`Panel ${panelLabel(id)} auto target win`}
                      className="gp-input tabular-nums h-11 w-28 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center font-bold"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-[var(--text-sm)]">
                    <span className="text-[var(--text-secondary)]">Stop if balance below</span>
                    <input
                      inputMode="decimal"
                      value={panel.balanceBelow}
                      onChange={(e) => patchPanel(id, { balanceBelow: e.target.value.replace(/[^\d.]/g, "") })}
                      aria-label={`Panel ${panelLabel(id)} auto balance floor`}
                      className="gp-input tabular-nums h-11 w-28 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center font-bold"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 text-[var(--text-sm)]">
                    <span className="text-[var(--text-secondary)]">Loss limit</span>
                    <input
                      inputMode="decimal"
                      value={panel.lossLimit}
                      onChange={(e) => patchPanel(id, { lossLimit: e.target.value.replace(/[^\d.]/g, "") })}
                      aria-label={`Panel ${panelLabel(id)} auto loss limit`}
                      className="gp-input tabular-nums h-11 w-28 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center font-bold"
                    />
                  </label>
                  {panel.session ? (
                    <Button
                      variant="warning"
                      size="lg"
                      fullWidth
                      loading={panel.autoPending}
                      disabled={panel.autoPending}
                      onClick={() => void stopAuto(id)}
                      data-testid={testId(id, "stop-auto")}
                    >
                      Stop auto bet
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="lg"
                      fullWidth
                      loading={panel.autoPending}
                      disabled={panel.autoPending || !betting.connected}
                      onClick={() => void startAuto(id)}
                      data-testid={testId(id, "start-auto")}
                    >
                      Start auto bet
                    </Button>
                  )}
                </div>
              ) : null}

              {panel.autoError ? (
                <InlineMessage tone="error" data-testid={testId(id, "auto-error")} className="text-[var(--text-xs)]">
                  {panel.autoError}
                </InlineMessage>
              ) : null}
              {panel.error ? (
                <InlineMessage tone="error" data-testid={testId(id, "bet-error")} className="rounded-lg bg-[var(--danger)]/10 p-2">
                  {panel.error}
                </InlineMessage>
              ) : null}
              {panel.settled ? (
                <InlineMessage tone="success" data-testid={testId(id, "settled")} className="rounded-lg bg-[var(--success)]/10 p-2">
                  Cashed out. The server returned {panel.settled.payout}.
                </InlineMessage>
              ) : null}

              {panel.openBet ? (
                waiting ? (
                  <Button variant="warning" size="lg" fullWidth loading={panel.cancelling} onClick={() => void cancelBet(id)} data-testid={testId(id, "cancel-bet")}>
                    Cancel bet
                  </Button>
                ) : (
                  <Button variant="success" size="lg" fullWidth loading={panel.cashingOut} disabled={panel.cashingOut} onClick={() => void cashOut(id)} data-testid={testId(id, "cash-out")} className="gp-glow-success cp-btn">
                    💰 Cash out {running ? `@ ${crash.multiplier.toFixed(2)}×` : "this bet"}
                  </Button>
                )
              ) : running && !panel.queued ? (
                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  disabled={!betting.connected || panel.placing || !!panel.session}
                  loading={panel.placing}
                  onClick={() => patchPanel(id, { queued: true })}
                  data-testid={testId(id, "place-bet")}
                >
                  Bet next round
                </Button>
              ) : running && panel.queued ? (
                <Button variant="warning" size="lg" fullWidth onClick={() => patchPanel(id, { queued: false })} data-testid={testId(id, "cancel-queued")}>
                  Queued — cancel
                </Button>
              ) : waiting && !panel.openBet ? (
                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  disabled={!canBetNow}
                  loading={panel.placing}
                  onClick={() => void place(id)}
                  data-testid={testId(id, "place-bet")}
                >
                  {panel.placing ? "Placing…" : `🚀 Bet ${panel.amount}`}
                </Button>
              ) : (
                <Button fullWidth disabled size="lg" data-testid={testId(id, "place-bet")}>
                  ⏳ Wait for round
                </Button>
              )}
            </Card>
          );
        })}
      </div>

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
                data-testid={row.panel ? `my-bet-${row.panel}` : undefined}
              >
                <span className="truncate text-[var(--text-secondary)]">{row.username}</span>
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
