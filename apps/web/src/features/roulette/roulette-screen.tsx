import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

import {
  ApiError,
  endpoints,
  type InstantBetResult,
  type RouletteBetKind,
  type RouletteWager,
} from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { ART, SceneBackdrop } from "../../components/visual-system.js";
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
  const balance = useSelector((s: RootState) => s.session.balance);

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
    <div className="relative min-h-screen overflow-hidden bg-[#07090D]">
      <SceneBackdrop artwork={ART.roulette} scrim="strong" opacity={0.4} />

      {/* HUD Bar */}
      <header className="relative z-10 flex items-center justify-between gap-1 border-b border-white/10 bg-[#07090D]/80 px-2 py-3 backdrop-blur-xl sm:gap-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1 sm:gap-3">
          <Link to="/" className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[#929BAA] transition hover:text-white sm:px-3 sm:text-sm">
            ← Lobby
          </Link>
          <div className="h-4 w-px bg-white/10" />
          <h1 className="truncate font-display text-sm font-extrabold tracking-tight text-white sm:text-lg">NEON ROULETTE</h1>
          <span className="rounded-full bg-[#985BFF]/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#985BFF]">Demo</span>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-4">
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 sm:gap-2 sm:px-3">
            <span className="hidden text-xs text-[#929BAA] sm:inline">Balance</span>
            <Money value={balance} currency={currency} size="sm" sign="none" className="font-bold text-[#D8B56A]" />
          </div>
          <Link to="/fairness" className="hidden text-xs text-[#929BAA] transition hover:text-[#00E5FF] sm:inline">Fair</Link>
        </div>
      </header>

      {/* Main Game Area */}
      <main className="relative z-10 flex flex-col items-center gap-6 px-4 py-6">
        {/* Roulette Wheel Display */}
        <div className="w-full max-w-2xl">
          <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#10141C] p-6 shadow-2xl">
            <div className="absolute inset-0 bg-gradient-to-b from-[#985BFF]/5 to-transparent" />
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#985BFF] to-transparent" />

            <SectionTitle>Wheel</SectionTitle>

            {/* Wheel visualization */}
            <div className="mt-4 flex justify-center">
              <div
                className={`relative flex h-32 w-32 items-center justify-center rounded-full border-4 transition-all duration-500 ${
                  busy ? "animate-spin border-[#985BFF]" : isWin ? "border-[#22C55E] shadow-[0_0_40px_rgba(34,197,94,0.3)]" : "border-[#985BFF]/50"
                }`}
                style={{
                  background: "radial-gradient(circle, #1a1a2e, #07090D)",
                }}
              >
                <span className="text-4xl font-bold text-white">
                  {drawn !== null ? drawn : "?"}
                </span>
                <div className="absolute inset-0 rounded-full border border-[#985BFF]/20" />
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
                  className={`h-10 w-14 rounded-xl border text-sm font-bold text-white transition-all ${
                    wager?.kind === "straight" && wager.number === n
                      ? "border-[#00E5FF] bg-[#00E5FF]/20 shadow-[0_0_15px_rgba(0,229,255,0.3)]"
                      : "border-white/10 bg-[#22C55E]/20 hover:border-[#00E5FF]/50"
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
                      className={`h-11 rounded-lg border text-xs font-bold text-white transition-all sm:h-9 ${
                        selected
                          ? "border-[#00E5FF] bg-[#00E5FF]/20 shadow-[0_0_10px_rgba(0,229,255,0.3)]"
                          : colour === "red"
                            ? "border-[#FF3B5C]/30 bg-[#FF3B5C]/10 hover:border-[#FF3B5C]/60"
                            : "border-white/10 bg-white/5 hover:border-white/20"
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
                    className={`min-h-[40px] rounded-xl border px-2 text-xs font-bold transition-all ${
                      selected
                        ? "border-[#00E5FF] bg-[#00E5FF]/20 text-[#00E5FF] shadow-[0_0_10px_rgba(0,229,255,0.2)]"
                        : "border-white/10 bg-white/5 text-[#929BAA] hover:border-white/20 hover:text-white"
                    }`}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Controls */}
        <div className="w-full max-w-md">
          <Card className="border-white/10 bg-[#10141C]/80 p-4 backdrop-blur-xl">
            <AmountInput value={amount} onChange={setAmount} min="1" currency={currency} disabled={busy} />
            <p className="mt-2 text-sm text-[#929BAA]" data-testid="selected-wager">
              {wager ? `Bet: ${describeWager(wager)}` : "No bet selected"}
            </p>
            <Button
              className="mt-3 w-full"
              onClick={() => void spin()}
              loading={busy}
              disabled={!wager || !amountValid || !online}
              data-testid="spin"
              style={{
                background: "linear-gradient(135deg, #985BFF, #397BFF)",
                boxShadow: "0 0 30px rgba(152, 91, 255, 0.3)",
              }}
            >
              {busy ? "Spinning…" : "SPIN"}
            </Button>
            {!online ? (
              <p className="mt-2 text-xs text-[#929BAA]">
                You are offline. A spin needs the server, because the server draws the number.
              </p>
            ) : null}
          </Card>
        </div>

        {/* Error */}
        {error ? (
          <div className="w-full max-w-md rounded-xl border border-[#FF3B5C]/30 bg-[#FF3B5C]/10 p-3 text-sm text-[#FF3B5C]" role="alert">
            {error}
          </div>
        ) : null}

        {/* Result */}
        {result ? (
          <div
            className={`w-full max-w-md rounded-2xl border p-4 transition-all duration-500 ${
              isWin
                ? "border-[#22C55E]/30 bg-[#22C55E]/5 shadow-[0_0_40px_rgba(34,197,94,0.15)]"
                : "border-white/10 bg-[#10141C]/50"
            }`}
            data-testid="result"
          >
            <div className="flex items-center justify-between">
              <SectionTitle action={
                <Badge tone={isWin ? "success" : "neutral"}>
                  {isWin ? "You won" : "No win"}
                </Badge>
              }>
                Result
              </SectionTitle>
            </div>
            <div className="mt-3 flex items-center gap-4">
              <div
                className={`grid h-14 w-14 place-items-center rounded-full text-xl font-bold text-white ${
                  isWin ? "bg-[#22C55E]/10 ring-2 ring-[#22C55E]/30" : "bg-white/5"
                }`}
                style={{
                  background:
                    drawn === null
                      ? "var(--surface-2)"
                      : colourOf(drawn) === "green"
                        ? "linear-gradient(135deg, #22C55E, #16A34A)"
                        : colourOf(drawn) === "red"
                          ? "linear-gradient(135deg, #FF3B5C, #DC2626)"
                          : "linear-gradient(135deg, #374151, #1F2937)",
                }}
                data-testid="drawn-number"
              >
                {drawn ?? "?"}
              </div>
              <div className="flex-1">
                <p className="font-semibold text-white">{resultWager ? describeWager(resultWager) : "Bet"}</p>
                <p className="text-sm text-[#929BAA]">
                  {isWin ? (
                    <>
                      Paid <Money value={result.outcome.payout} currency={currency} /> at{" "}
                      <span className="font-bold text-[#22C55E]">{Number(result.outcome.multiplier).toFixed(2)}×</span>
                    </>
                  ) : (
                    <>Stake lost on {drawn ?? "the draw"}</>
                  )}
                </p>
              </div>
              {isWin ? <PartyPopper size={28} className="text-[var(--success)]" aria-hidden /> : null}
            </div>
            {result.outcome.status === "won" && !result.payoutDelivered ? (
              <p role="alert" className="mt-3 text-sm text-[#FF3B5C]">
                The win was recorded but the payout did not reach your wallet yet. It is logged for
                reconciliation — contact support if the balance does not update.
              </p>
            ) : null}
          </div>
        ) : null}
      </main>
    </div>
  );
}
