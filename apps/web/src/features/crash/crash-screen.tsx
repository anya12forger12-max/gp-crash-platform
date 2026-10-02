import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Button, AmountInput, Card, Multiplier, Badge, Chip, EmptyState } from "@gp/ui";
import { CrashRenderer } from "./canvas.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { roundSnapshot } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

/** One rendered feed row. `username` is already a server-side pseudonym. */
interface FeedRow {
  key: string;
  username: string;
  amount: string;
  multiplier?: string;
  payout?: string;
}


/** Mirrors the server: m = elapsed * growth, snapped to each tick. See 05_SERVICE_LOGIC.md. */
const GROWTH_PER_SECOND = 0.06;

export function CrashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const crash = useSelector((s: RootState) => s.session.crash);
  const recent = useSelector((s: RootState) => s.session.recentCrashPoints);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CrashRenderer | null>(null);
  const [tab, setTab] = useState<"all" | "wins" | "mine">("all");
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
  const [inFlight, setInFlight] = useState<string | null>(null);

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
        // client mirrors the server's elapsed time; it never invents the outcome
        const e = state.status === "running" && state.startedAt ? (Date.now() - state.startedAt) / 1000 : 0;
        elapsedRef.current = e;
        renderer.draw({
          phase: state.status,
          multiplier: state.status === "running" ? Math.max(state.multiplier, 1 + e * GROWTH_PER_SECOND) : state.multiplier,
          crashPoint: state.crashPoint ?? null,
          nextRoundIn: state.nextRoundIn,
          seedHash: state.serverSeedHash,
          elapsed: e,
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
    const pull = async () => {
      try {
        const snap = await endpoints.crashCurrent();
        if (stop) return;
        dispatch(
          roundSnapshot({
            roundId: snap.roundId,
            status: snap.status,
            startedAt: snap.startedAt ? Date.parse(snap.startedAt) : null,
            crashPoint: snap.crashPoint ?? undefined,
            serverSeedHash: snap.serverSeedHash,
            nextRoundIn: snap.nextRoundIn,
            multiplier: snap.crashPoint ?? 1,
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

  const running = crash.status === "running";
  const canBet = running && !inFlight;

  return (
    <div className="flex min-h-full flex-col gap-3 p-3">
      {/* recent rounds */}
      <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3">
        {recent.length === 0 ? (
          <span className="py-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            Round history appears here after the first crash
          </span>
        ) : (
          recent.map((cp, i) => (
            <Chip key={`${cp}-${i}`} onClick={() => navigate("/fairness")}>
              <Multiplier value={cp} size="sm" />
            </Chip>
          ))
        )}
      </div>

      {/* canvas */}
      <div className="relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]"
        style={{ height: "42vh", minHeight: 220 }}>
        <canvas ref={canvasRef} className="block h-full w-full" />
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
          <Badge tone={running ? "live" : "neutral"} pulse={running}>
            {running ? "LIVE" : crash.status === "crashed" ? "CRASHED" : "WAITING"}
          </Badge>
        </div>
        {inFlight ? (
          <div className="pointer-events-none absolute right-3 top-3">
            <Badge tone="success">🎉 In flight at {Number(inFlight).toFixed(2)}×</Badge>
          </div>
        ) : null}
      </div>

      {/* bet panel */}
      <Card className="flex flex-col gap-3 p-3">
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
          <button
            type="button"
            role="switch"
            aria-checked={autoCashout}
            aria-label="Auto cash-out"
            onClick={() => setAutoCashout((v) => !v)}
            className="relative h-7 w-12 rounded-full transition-colors"
            style={{ background: autoCashout ? "var(--success)" : "var(--surface-2)" }}
          >
            <span
              className="absolute top-1 h-5 w-5 rounded-full bg-white transition-all"
              style={{ left: autoCashout ? 24 : 4 }}
            />
          </button>
        </div>
        {autoCashout ? (
          <div className="flex items-center gap-2">
            <input
              inputMode="decimal"
              value={autoAt}
              onChange={(e) => setAutoAt(e.target.value.replace(/[^\d.]/g, ""))}
              aria-label="Auto cash-out multiplier"
              className="tabular-nums h-11 flex-1 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[var(--text-base)] font-bold"
            />
            <span className="text-[var(--text-sm)] text-[var(--text-muted)]">×</span>
          </div>
        ) : null}

        {inFlight ? (
          <Button
            variant="success"
            size="lg"
            fullWidth
            onClick={() => {
              setInFlight(null);
              rendererRef.current?.cashout("₹18.50", elapsedRef.current + 1, elapsedRef.current, 6);
            }}
          >
            💰 Cash out ₹{(Number(amount) * (elapsedRef.current + 1)).toFixed(2)}
          </Button>
        ) : (
          <Button variant="primary" size="lg" fullWidth disabled={!canBet} onClick={() => setInFlight("1.00")}>
            {running ? "🚀 Place bet" : "⏳ Wait for round"}
          </Button>
        )}
      </Card>

      {/* tabs */}
      <Card className="flex flex-col">
        <div className="flex gap-2 border-b border-[var(--border)] p-2">
          {(["all", "wins", "mine"] as const).map((t) => (
            <Chip key={t} active={tab === t} onClick={() => setTab(t)} className="flex-1">
              {t === "all" ? "🎰 All Bets" : t === "wins" ? "✨ Live Wins" : "🎯 My Bets"}
            </Chip>
          ))}
        </div>
        {rows.length === 0 ? (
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
    </div>
  );
}
