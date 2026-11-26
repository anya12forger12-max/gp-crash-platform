import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Money, SectionTitle } from "@gp/ui";

import {
  ApiError,
  endpoints,
  type InstantBetResult,
  type RouletteBetKind,
  type RouletteWager,
} from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { ART, PageFrame, PageIntro } from "../../components/visual-system.js";
import {
  GAME_ACCENT,
  GAME_ACTION_STYLE,
  GameNotice,
  GamePanel,
  GameResultPanel,
} from "../../components/game-surface.js";
import { PartyPopper } from "lucide-react";

/**
 * Roulette: immersive 2077 gaming experience.
 *
 * Full-screen luxury futuristic roulette lounge with animated wheel,
 * elegant betting area, and cinematic result presentation.
 * All game logic preserved — server authoritative.
 */

const RED_NUMBERS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

const zero = [0];
const first = Array.from({ length: 12 }, (_, i) => i + 1);
const second = Array.from({ length: 12 }, (_, i) => i + 13);
const third = Array.from({ length: 12 }, (_, i) => i + 25);

interface OutsideBet {
  kind: RouletteBetKind;
  label: string;
  number?: number;
}

const OUTSIDE_BETS: OutsideBet[] = [
  { kind: "red", label: "Red" },
  { kind: "black", label: "Black" },
  { kind: "odd", label: "Odd" },
  { kind: "even", label: "Even" },
  { kind: "low", label: "1–18" },
  { kind: "high", label: "19–36" },
  { kind: "dozen", label: "1st 12", number: 1 },
  { kind: "dozen", label: "2nd 12", number: 2 },
  { kind: "dozen", label: "3rd 12", number: 3 },
  { kind: "column", label: "Col 1", number: 1 },
  { kind: "column", label: "Col 2", number: 2 },
  { kind: "column", label: "Col 3", number: 3 },
];

function wagerKey(w: RouletteWager): string {
  return `${w.kind}:${w.number ?? ""}`;
}

function describeWager(w: RouletteWager): string {
  switch (w.kind) {
    case "straight":
      return `Straight ${w.number}`;
    case "dozen":
      return `${w.number === 1 ? "1st" : w.number === 2 ? "2nd" : "3rd"} dozen`;
    case "column":
      return `Column ${w.number}`;
    default:
      return w.kind.charAt(0).toUpperCase() + w.kind.slice(1);
  }
}

function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the spin could not be placed";
}

export function RouletteScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);

  const [amount, setAmount] = useState("10");
  const [wager, setWager] = useState<RouletteWager | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InstantBetResult | null>(null);
  const [resultWager, setResultWager] = useState<RouletteWager | null>(null);
  const [error, setError] = useState<string | null>(null);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0;
  }, [amount]);

  const drawn = typeof result?.outcome.detail?.outcome === "number" ? result.outcome.detail.outcome : null;

  const colourOf = (n: number): "green" | "red" | "black" =>
    n === 0 ? "green" : RED_NUMBERS.has(n) ? "red" : "black";

  async function spin(): Promise<void> {
    if (!wager) {
      setError("Pick a number or an outside bet first.");
      return;
    }
    if (!amountValid) {
      setError("Enter a stake greater than zero.");
      return;
    }
    if (!user?.id) {
      setError("Your session is not ready yet; sign in again.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    setResultWager(wager);
    try {
      const res = await endpoints.placeInstantBet("roulette", {
        userId: user.id,
        amount,
        idempotencyKey: newIdempotencyKey(),
        bet: wager,
      });
      setResult(res);
      if (res.balance) dispatch(balanceUpdated(res.balance));
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const isWin = result?.outcome.status === "won";

  return (
    <PageFrame>
      <PageIntro
        eyebrow="The wheel"
        title="Neon Roulette"
        artwork={ART.roulette}
        description="Pick a number or an outside bet. The wheel is drawn by the service; the number shown here is always the number it reported."
        actions={
          <Link to="/fairness" className="min-h-11 rounded-[var(--radius-chip)] border border-[var(--hairline)] bg-[var(--glass)] px-4 py-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]">
            Provably fair
          </Link>
        }
      />

      {/* Roulette Wheel Display */}
      <div className="mx-auto w-full max-w-2xl">
        <GamePanel accent={GAME_ACCENT.roulette} className="p-6">
            <SectionTitle>Wheel</SectionTitle>

            {/* Wheel visualization */}
            <div className="mt-4 flex justify-center">
              <div
                className={`relative flex h-32 w-32 items-center justify-center rounded-full border-4 transition-all duration-500 ${
                  busy
                    ? "animate-spin border-[var(--purple)]"
                    : isWin
                      ? "border-[var(--success)] shadow-[0_0_40px_color-mix(in_srgb,var(--success)_30%,transparent)]"
                      : "border-[color-mix(in_srgb,var(--purple)_50%,transparent)]"
                }`}
                style={{ background: "radial-gradient(circle, var(--surface-2), var(--bg))" }}
              >
                <span className="text-4xl font-bold text-[var(--text)]">
                  {drawn !== null ? drawn : "?"}
                </span>
                <div className="absolute inset-0 rounded-full border border-[color-mix(in_srgb,var(--purple)_20%,transparent)]" />
              </div>
            </div>

            {/* Zero */}
            <div className="mt-4 flex justify-center">
              {zero.map((n) => (
                <button
                  key={n}
                  type="button"
                  data-testid={`cell-${n}`}
                  aria-label={`Straight ${n}`}
                  aria-pressed={wager?.kind === "straight" && wager.number === n}
                  onClick={() => setWager({ kind: "straight", number: n })}
                  className={`game-wager-cell game-wager-cell--green w-14 text-sm ${
                    wager?.kind === "straight" && wager.number === n ? "game-wager-cell--selected" : ""
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            {/* Number grid */}
            {[first, second, third].map((row, i) => (
              <div key={i} className="mt-2 grid grid-cols-6 gap-1 sm:grid-cols-12">
                {row.map((n) => {
                  const colour = colourOf(n);
                  const selected = wager?.kind === "straight" && wager.number === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      data-testid={`cell-${n}`}
                      aria-label={`Straight ${n}`}
                      aria-pressed={selected}
                      onClick={() => setWager({ kind: "straight", number: n })}
                      className={`game-wager-cell ${
                        selected
                          ? "game-wager-cell--selected"
                          : colour === "red"
                            ? "game-wager-cell--red"
                            : ""
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            ))}

            {/* Outside bets */}
            <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4">
              {OUTSIDE_BETS.map((b) => {
                const selected = wager?.kind === b.kind && (b.number === undefined || b.number === wager.number);
                return (
                  <button
                    key={wagerKey(b)}
                    type="button"
                    data-testid={`outside-${b.kind}-${b.number ?? ""}`}
                    aria-pressed={selected}
                    onClick={() => setWager({ kind: b.kind, ...(b.number !== undefined ? { number: b.number } : {}) })}
                    className={`game-wager-cell px-2 ${selected ? "game-wager-cell--selected" : "text-[var(--text-muted)]"}`}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
        </GamePanel>
      </div>

      {/* Controls */}
      <div className="mx-auto w-full max-w-md">
        <GamePanel accent={GAME_ACCENT.roulette} className="p-4">
          <AmountInput value={amount} onChange={setAmount} min="1" currency={currency} disabled={busy} />
          <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="selected-wager">
            {wager ? `Bet: ${describeWager(wager)}` : "No bet selected"}
          </p>
          <Button
            className="mt-3 w-full"
            onClick={() => void spin()}
            loading={busy}
            disabled={!wager || !amountValid || !online}
            data-testid="spin"
            style={GAME_ACTION_STYLE}
          >
            {busy ? "Spinning…" : "SPIN"}
          </Button>
          {!online ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              You are offline. A spin needs the server, because the server draws the number.
            </p>
          ) : null}
        </GamePanel>
      </div>

      {error ? <GameNotice className="mx-auto w-full max-w-md">{error}</GameNotice> : null}

      {result ? (
        <GameResultPanel
          tone={isWin ? "success" : "neutral"}
          className="mx-auto w-full max-w-md"
          data-testid="result"
        >
          <SectionTitle action={
            <Badge tone={isWin ? "success" : "neutral"}>
              {isWin ? "You won" : "No win"}
            </Badge>
          }>
            Result
          </SectionTitle>
          <div className="mt-3 flex items-center gap-4">
            <div
              className={`game-draw-chip ${isWin ? "game-draw-chip--win" : ""}`}
              style={{
                background:
                  drawn === null
                    ? "var(--surface-2)"
                    : colourOf(drawn) === "green"
                      ? "var(--grad-success)"
                      : colourOf(drawn) === "red"
                        ? "var(--grad-brand)"
                        : "var(--surface-2)",
              }}
              data-testid="drawn-number"
            >
              {drawn ?? "?"}
            </div>
            <div className="flex-1">
              <p className="font-semibold text-[var(--text)]">{resultWager ? describeWager(resultWager) : "Bet"}</p>
              <p className="text-sm text-[var(--text-muted)]">
                {isWin ? (
                  <>
                    Paid <Money value={result.outcome.payout} currency={currency} /> at{" "}
                    <span className="font-bold text-[var(--success)]">{Number(result.outcome.multiplier).toFixed(2)}×</span>
                  </>
                ) : (
                  <>Stake lost on {drawn ?? "the draw"}</>
                )}
              </p>
            </div>
            {isWin ? <PartyPopper size={28} className="text-[var(--success)]" aria-hidden /> : null}
          </div>
          {result.outcome.status === "won" && !result.payoutDelivered ? (
            <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
              The win was recorded but the payout did not reach your wallet yet. It is logged for
              reconciliation — contact support if the balance does not update.
            </p>
          ) : null}
        </GameResultPanel>
      ) : null}
    </PageFrame>
  );
}
